use crate::{
    LoadContextOptions, LoadRequestOptions, PlayContext,
    context_resolver::{ContextAction, ContextResolver, ResolveContext},
    core::{
        Error, Session, SpotifyUri,
        authentication::Credentials,
        dealer::{
            manager::{BoxedStream, BoxedStreamResult, Reply, RequestReply},
            protocol::{Command, FallbackWrapper, Message, Request, SkipTo},
        },
        session::UserAttributes,
        spclient::TransferRequest,
    },
    model::{LoadRequest, PlayingTrack, SpircPlayStatus},
    playback::{
        mixer::Mixer,
        player::{Player, PlayerEvent, PlayerEventChannel},
    },
    protocol::{
        connect::{Cluster, ClusterUpdate, DeviceInfo, LogoutCommand, SetVolumeCommand},
        context::Context,
        explicit_content_pubsub::UserAttributesUpdate,
        player::{PlayerState, ProvidedTrack},
        playlist4_external::PlaylistModificationInfo,
        social_connect_v2::SessionUpdate,
        transfer_state::TransferState,
        user_attributes::UserAttributesMutation,
    },
    state::{
        context::{ContextType, ResetContext},
        provider::IsProvider,
        {ConnectConfig, ConnectState},
    },
};
use futures_util::StreamExt;
use librespot_protocol::context_page::ContextPage;
use protobuf::MessageField;
use std::{
    future::Future,
    sync::Arc,
    sync::atomic::{AtomicUsize, Ordering},
    time::{Duration, SystemTime, UNIX_EPOCH},
};
use thiserror::Error;
use tokio::{
    sync::{mpsc, oneshot},
    time::sleep,
};

#[derive(Debug, Error)]
enum SpircError {
    #[error("response payload empty")]
    NoData,
    #[error("{0} had no uri")]
    NoUri(&'static str),
    #[error("message pushed for another URI")]
    InvalidUri(String),
    #[error("failed to put connect state for new device")]
    FailedDealerSetup,
    #[error("unknown endpoint: {0:#?}")]
    UnknownEndpoint(serde_json::Value),
    #[error("this is not the active device")]
    NotActive,
    #[error("the list has no tracks")]
    EmptyContext,
}

impl From<SpircError> for Error {
    fn from(err: SpircError) -> Self {
        use SpircError::*;
        match err {
            NoData | NoUri(_) => Error::unavailable(err),
            NotActive => Error::failed_precondition(err),
            EmptyContext => Error::not_found(err),
            InvalidUri(_) | FailedDealerSetup => Error::aborted(err),
            UnknownEndpoint(_) => Error::unimplemented(err),
        }
    }
}

struct SpircTask {
    player: Arc<Player>,
    mixer: Arc<dyn Mixer>,

    /// the state management object
    connect_state: ConnectState,
    connect_established: bool,

    play_request_id: Option<u64>,
    play_status: SpircPlayStatus,

    connection_id_update: BoxedStreamResult<String>,
    connect_state_update: BoxedStreamResult<ClusterUpdate>,
    connect_state_volume_update: BoxedStreamResult<SetVolumeCommand>,
    connect_state_logout_request: BoxedStreamResult<LogoutCommand>,
    playlist_update: BoxedStreamResult<PlaylistModificationInfo>,
    session_update: BoxedStreamResult<FallbackWrapper<SessionUpdate>>,
    connect_state_command: BoxedStream<RequestReply>,
    user_attributes_update: BoxedStreamResult<UserAttributesUpdate>,
    user_attributes_mutation: BoxedStreamResult<UserAttributesMutation>,

    commands: Option<mpsc::UnboundedReceiver<SpircCommand>>,
    player_events: Option<PlayerEventChannel>,

    context_resolver: ContextResolver,

    shutdown: bool,
    session: Session,

    /// is set when transferring, and used after resolving the contexts to finish the transfer
    pub transfer_state: Option<TransferState>,

    /// when set to true, it will update the volume after [VOLUME_UPDATE_DELAY],
    /// when no other future resolves, otherwise resets the delay
    update_volume: bool,

    /// when set to true, it will update the volume after [UPDATE_STATE_DELAY],
    /// when no other future resolves, otherwise resets the delay
    update_state: bool,

    spirc_id: usize,

    observer: Option<mpsc::UnboundedSender<SpircNews>>,

    /// Rustify: how many tracks in a row could not be loaded, and whether that stopped the playback
    unavailable: usize,
    halted: Option<Halt>,

    /// Rustify: the time of the shared state that first showed this device as the active one. Until
    /// there is one, and for states older than it, another active device is no news.
    active_from: Option<i64>,

    /// Rustify: the track the player has come to the end of
    ended_uri: Option<String>,
}

/// Rustify: after this many refused keys in a row the playback stops, instead of running through the
/// whole list and asking for a key for each track of it
const REFUSED_LIMIT: usize = 2;
/// Rustify: the same for tracks that could not be loaded for another reason. Old lists have several in
/// a row that are simply gone.
const UNAVAILABLE_LIMIT: usize = 10;

/// Rustify: what to make of so many refused keys and unavailable tracks in a row
fn reason_to_halt(refused: usize, unavailable: usize) -> Option<Halt> {
    // both, as one track may ask for its key twice
    if refused.min(unavailable) >= REFUSED_LIMIT {
        Some(Halt::Refused)
    } else if unavailable >= UNAVAILABLE_LIMIT {
        Some(Halt::Unavailable)
    } else {
        None
    }
}

/// Rustify: why the playback stopped by itself
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Halt {
    /// Spotify does not give out the keys to its music
    Refused,
    /// many tracks in a row could not be loaded
    Unavailable,
}

static SPIRC_COUNTER: AtomicUsize = AtomicUsize::new(0);

/// Rustify: what an observer of a [`Spirc`] is told. The handle itself only takes commands and
/// says nothing about the queue, the other devices or what came of a command.
#[derive(Debug, Clone)]
pub enum SpircNews {
    /// The playback state shared by all devices of the user, as the server sent it.
    Cluster(Box<Cluster>),
    /// What this device itself is doing. Newer than any cluster while `active` is set.
    Own {
        /// whether this device is the one playing
        active: bool,
        /// this device as it announces itself, including its volume
        device: Box<DeviceInfo>,
        /// track, queue, position and options
        player: Box<PlayerState>,
    },
    /// The playback stopped by itself because tracks could not be loaded; none once one plays again.
    Halted(Option<Halt>),
}

#[derive(Debug)]
enum SpircCommand {
    /// Rustify: any command another device could send, run here, with its outcome.
    Run(Box<Command>, oneshot::Sender<Result<(), Error>>),
    Play,
    PlayPause,
    Pause,
    Prev,
    Next,
    VolumeUp,
    VolumeDown,
    Shutdown,
    Shuffle(bool),
    Repeat(bool),
    RepeatTrack(bool),
    Disconnect {
        pause: bool,
    },
    SetPosition(u32),
    SetVolume(u16),
    /// Rustify: see [Spirc::silence]
    Silence,
    Activate,
    Transfer(Option<TransferRequest>),
    Load(LoadRequest),
}

const CONTEXT_FETCH_THRESHOLD: usize = 2;
/// Rustify: how many more pages of a list are searched for the track to start with
const MORE_PAGES: usize = 20;

// delay to update volume after a certain amount of time, instead on each update request
const VOLUME_UPDATE_DELAY: Duration = Duration::from_millis(500);
// to reduce updates to remote, we group some request by waiting for a set amount of time
const UPDATE_STATE_DELAY: Duration = Duration::from_millis(200);

/// The spotify connect handle
pub struct Spirc {
    commands: mpsc::UnboundedSender<SpircCommand>,
}

impl Spirc {
    /// Initializes a new spotify connect device
    ///
    /// The returned tuple consists out of a handle to the [`Spirc`] that
    /// can control the local connect device when active. And a [`Future`]
    /// which represents the [`Spirc`] event loop that processes the whole
    /// connect device logic.
    pub async fn new(
        config: ConnectConfig,
        session: Session,
        credentials: Credentials,
        player: Arc<Player>,
        mixer: Arc<dyn Mixer>,
    ) -> Result<(Spirc, impl Future<Output = ()> + use<>), Error> {
        Self::with_observer(config, session, credentials, player, mixer, None).await
    }

    /// Rustify: like [`Spirc::new`], and tells `observer` about every change of the shared state and
    /// of this device's own.
    pub async fn with_observer(
        config: ConnectConfig,
        session: Session,
        credentials: Credentials,
        player: Arc<Player>,
        mixer: Arc<dyn Mixer>,
        observer: Option<mpsc::UnboundedSender<SpircNews>>,
    ) -> Result<(Spirc, impl Future<Output = ()> + use<>), Error> {
        fn extract_connection_id(msg: Message) -> Result<String, Error> {
            let connection_id = msg
                .headers
                .get("Spotify-Connection-Id")
                .ok_or_else(|| SpircError::InvalidUri(msg.uri.clone()))?;
            Ok(connection_id.to_owned())
        }

        let spirc_id = SPIRC_COUNTER.fetch_add(1, Ordering::AcqRel);
        debug!("new Spirc[{spirc_id}]");

        let connect_state = ConnectState::new(config, &session);

        let connection_id_update = session
            .dealer()
            .listen_for("hm://pusher/v1/connections/", extract_connection_id)?;

        let connect_state_update = session
            .dealer()
            .listen_for("hm://connect-state/v1/cluster", Message::from_raw)?;

        let connect_state_volume_update = session
            .dealer()
            .listen_for("hm://connect-state/v1/connect/volume", Message::from_raw)?;

        let connect_state_logout_request = session
            .dealer()
            .listen_for("hm://connect-state/v1/connect/logout", Message::from_raw)?;

        let playlist_update = session
            .dealer()
            .listen_for("hm://playlist/v2/playlist/", Message::from_raw)?;

        let session_update = session
            .dealer()
            .listen_for("social-connect/v2/session_update", Message::try_from_json)?;

        let user_attributes_update = session
            .dealer()
            .listen_for("spotify:user:attributes:update", Message::from_raw)?;

        // can be trigger by toggling autoplay in a desktop client
        let user_attributes_mutation = session
            .dealer()
            .listen_for("spotify:user:attributes:mutated", Message::from_raw)?;

        let connect_state_command = session
            .dealer()
            .handle_for("hm://connect-state/v1/player/command")?;

        // pre-acquire client_token, preventing multiple request while running
        let _ = session.spclient().client_token().await?;

        // Connect *after* all message listeners are registered
        session.connect(credentials, true).await?;

        // pre-acquire access_token (we need to be authenticated to retrieve a token)
        let _ = session.login5().auth_token().await?;

        let (cmd_tx, cmd_rx) = mpsc::unbounded_channel();

        let player_events = player.get_player_event_channel();

        let mut task = SpircTask {
            player,
            mixer,

            connect_state,
            connect_established: false,

            play_request_id: None,
            play_status: SpircPlayStatus::Stopped,

            connection_id_update,
            connect_state_update,
            connect_state_volume_update,
            connect_state_logout_request,
            playlist_update,
            session_update,
            connect_state_command,
            user_attributes_update,
            user_attributes_mutation,
            commands: Some(cmd_rx),
            player_events: Some(player_events),

            context_resolver: ContextResolver::new(session.clone()),

            shutdown: false,
            session,

            transfer_state: None,
            update_volume: false,
            update_state: false,

            spirc_id,
            observer,
            unavailable: 0,
            halted: None,
            active_from: None,
            ended_uri: None,
        };

        let spirc = Spirc { commands: cmd_tx };

        let initial_volume = task.connect_state.device_info().volume;
        task.connect_state.set_volume(0);

        match initial_volume.try_into() {
            Ok(volume) => {
                task.set_volume(volume);
                // we don't want to update the volume initially,
                // we just want to set the mixer to the correct volume
                task.update_volume = false;
            }
            Err(why) => error!("failed to update initial volume: {why}"),
        };

        Ok((spirc, task.run()))
    }

    /// Rustify: runs a command here the way it would be if another device had sent it. Unlike the
    /// other methods it reaches what those cannot (the queue, starting at one entry of a list), and
    /// it says how it went.
    pub async fn run(&self, command: Command) -> Result<(), Error> {
        let (done, outcome) = oneshot::channel();
        self.commands
            .send(SpircCommand::Run(Box::new(command), done))?;
        outcome.await.map_err(Error::aborted)?
    }

    /// Safely shutdowns the spirc.
    ///
    /// This pauses the playback, disconnects the connect device and
    /// bring the future initially returned to an end.
    pub fn shutdown(&self) -> Result<(), Error> {
        Ok(self.commands.send(SpircCommand::Shutdown)?)
    }

    /// Resumes the playback
    ///
    /// Does nothing if we are not the active device, or it isn't paused.
    pub fn play(&self) -> Result<(), Error> {
        Ok(self.commands.send(SpircCommand::Play)?)
    }

    /// Resumes or pauses the playback
    ///
    /// Does nothing if we are not the active device.
    pub fn play_pause(&self) -> Result<(), Error> {
        Ok(self.commands.send(SpircCommand::PlayPause)?)
    }

    /// Pauses the playback
    ///
    /// Does nothing if we are not the active device, or if it isn't playing.
    pub fn pause(&self) -> Result<(), Error> {
        Ok(self.commands.send(SpircCommand::Pause)?)
    }

    /// Seeks to the beginning or skips to the previous track.
    ///
    /// Seeks to the beginning when the current track position
    /// is greater than 3 seconds.
    ///
    /// Does nothing if we are not the active device.
    pub fn prev(&self) -> Result<(), Error> {
        Ok(self.commands.send(SpircCommand::Prev)?)
    }

    /// Skips to the next track.
    ///
    /// Does nothing if we are not the active device.
    pub fn next(&self) -> Result<(), Error> {
        Ok(self.commands.send(SpircCommand::Next)?)
    }

    /// Increases the volume by configured steps of [ConnectConfig].
    ///
    /// Does nothing if we are not the active device.
    pub fn volume_up(&self) -> Result<(), Error> {
        Ok(self.commands.send(SpircCommand::VolumeUp)?)
    }

    /// Decreases the volume by configured steps of [ConnectConfig].
    ///
    /// Does nothing if we are not the active device.
    pub fn volume_down(&self) -> Result<(), Error> {
        Ok(self.commands.send(SpircCommand::VolumeDown)?)
    }

    /// Shuffles the playback according to the value.
    ///
    /// If true shuffles/reshuffles the playback. Otherwise, does
    /// nothing (if not shuffled) or unshuffles the playback while
    /// resuming at the position of the current track.
    ///
    /// Does nothing if we are not the active device.
    pub fn shuffle(&self, shuffle: bool) -> Result<(), Error> {
        Ok(self.commands.send(SpircCommand::Shuffle(shuffle))?)
    }

    /// Repeats the playback context according to the value.
    ///
    /// Does nothing if we are not the active device.
    pub fn repeat(&self, repeat: bool) -> Result<(), Error> {
        Ok(self.commands.send(SpircCommand::Repeat(repeat))?)
    }

    /// Repeats the current track if true.
    ///
    /// Does nothing if we are not the active device.
    ///
    /// Skipping to the next track disables the repeating.
    pub fn repeat_track(&self, repeat: bool) -> Result<(), Error> {
        Ok(self.commands.send(SpircCommand::RepeatTrack(repeat))?)
    }

    /// Update the volume to the given value.
    ///
    /// Rustify: also while this is not the active device.
    pub fn set_volume(&self, volume: u16) -> Result<(), Error> {
        Ok(self.commands.send(SpircCommand::SetVolume(volume))?)
    }

    /// Rustify: stops playing and being a device that can play; see [ConnectConfig::silent].
    pub fn silence(&self) -> Result<(), Error> {
        Ok(self.commands.send(SpircCommand::Silence)?)
    }

    /// Updates the position to the given value.
    ///
    /// Does nothing if we are not the active device.
    ///
    /// If value is greater than the track duration,
    /// the update is ignored.
    pub fn set_position_ms(&self, position_ms: u32) -> Result<(), Error> {
        Ok(self.commands.send(SpircCommand::SetPosition(position_ms))?)
    }

    /// Load a new context and replace the current.
    ///
    /// Does nothing if we are not the active device.
    ///
    /// Does not overwrite the queue.
    pub fn load(&self, command: LoadRequest) -> Result<(), Error> {
        Ok(self.commands.send(SpircCommand::Load(command))?)
    }

    /// Disconnects the current device and pauses the playback according the value.
    ///
    /// Does nothing if we are not the active device.
    pub fn disconnect(&self, pause: bool) -> Result<(), Error> {
        Ok(self.commands.send(SpircCommand::Disconnect { pause })?)
    }

    /// Acquires the control as active connect device.
    ///
    /// Does not [Spirc::transfer] the playback. Does nothing if we are not the active device.
    pub fn activate(&self) -> Result<(), Error> {
        Ok(self.commands.send(SpircCommand::Activate)?)
    }

    /// Acquires the control as active connect device over the transfer flow.
    ///
    /// Does nothing if we are not the active device.
    pub fn transfer(&self, transfer_request: Option<TransferRequest>) -> Result<(), Error> {
        Ok(self
            .commands
            .send(SpircCommand::Transfer(transfer_request))?)
    }
}

impl SpircTask {
    async fn run(mut self) {
        // simplify unwrapping of received item or parsed result
        macro_rules! unwrap {
            ( $next:expr, |$some:ident| $use_some:expr ) => {
                match $next {
                    Some($some) => $use_some,
                    None => {
                        error!("{} selected, but none received", stringify!($next));
                        break;
                    }
                }
            };
            ( $next:expr, match |$ok:ident| $use_ok:expr ) => {
                unwrap!($next, |$ok| match $ok {
                    Ok($ok) => $use_ok,
                    Err(why) => error!("could not parse {}: {}", stringify!($ok), why),
                })
            };
        }

        if let Err(why) = self.session.dealer().start().await {
            error!("starting dealer failed: {why}");
            return;
        }

        while !self.session.is_invalid() && !self.shutdown {
            let commands = self.commands.as_mut();
            let player_events = self.player_events.as_mut();

            // when state and volume update have a higher priority than context resolving
            // because of that the context resolving has to wait, so that the other tasks can finish
            let allow_context_resolving = !self.update_state && !self.update_volume;

            tokio::select! {
                // startup of the dealer requires a connection_id, which is retrieved at the very beginning
                connection_id_update = self.connection_id_update.next() => unwrap! {
                    connection_id_update,
                    match |connection_id| if let Err(why) = self.handle_connection_id_update(connection_id).await {
                        error!("failed handling connection id update: {why}");
                        break;
                    }
                },
                // main dealer update of any remote device updates
                cluster_update = self.connect_state_update.next() => unwrap! {
                    cluster_update,
                    match |cluster_update| if let Err(e) = self.handle_cluster_update(cluster_update).await {
                        error!("could not dispatch connect state update: {e}");
                    }
                },
                // main dealer request handling (dealer expects an answer)
                request = self.connect_state_command.next() => unwrap! {
                    request,
                    |request| if let Err(e) = self.handle_connect_state_request(request).await {
                        error!("couldn't handle connect state command: {e}");
                    }
                },
                // volume request handling is send separately (it's more like a fire forget)
                volume_update = self.connect_state_volume_update.next() => unwrap! {
                    volume_update,
                    match |volume_update| match volume_update.volume.try_into() {
                        Ok(volume) => self.set_volume(volume),
                        Err(why) => error!("can't update volume, failed to parse i32 to u16: {why}")
                    }
                },
                logout_request = self.connect_state_logout_request.next() => unwrap! {
                    logout_request,
                    |logout_request| {
                        error!("received logout request, currently not supported: {logout_request:#?}");
                        // todo: call logout handling
                    }
                },
                playlist_update = self.playlist_update.next() => unwrap! {
                    playlist_update,
                    match |playlist_update| if let Err(why) = self.handle_playlist_modification(playlist_update) {
                        error!("failed to handle playlist modification: {why}")
                    }
                },
                user_attributes_update = self.user_attributes_update.next() => unwrap! {
                    user_attributes_update,
                    match |attributes| self.handle_user_attributes_update(attributes)
                },
                user_attributes_mutation = self.user_attributes_mutation.next() => unwrap! {
                    user_attributes_mutation,
                    match |attributes| self.handle_user_attributes_mutation(attributes)
                },
                session_update = self.session_update.next() => unwrap! {
                    session_update,
                    match |session_update| self.handle_session_update(session_update)
                },
                cmd = async { commands?.recv().await }, if commands.is_some() && self.connect_established => if let Some(cmd) = cmd {
                    if let Err(e) = self.handle_command(cmd).await {
                        debug!("could not dispatch command: {e}");
                    }
                },
                event = async { player_events?.recv().await }, if player_events.is_some() => if let Some(event) = event {
                    if let Err(e) = self.handle_player_event(event) {
                        error!("could not dispatch player event: {e}");
                    }
                },
                _ = async { sleep(UPDATE_STATE_DELAY).await }, if self.update_state => {
                    self.update_state = false;

                    if let Err(why) = self.notify().await {
                        error!("state update: {why}")
                    }
                },
                _ = async { sleep(VOLUME_UPDATE_DELAY).await }, if self.update_volume => {
                    self.update_volume = false;

                    info!("delayed volume update for all devices: volume is now {}", self.connect_state.device_info().volume);
                    if let Err(why) = self.connect_state.notify_volume_changed(&self.session).await {
                        error!("error updating connect state for volume update: {why}")
                    }

                    // for some reason the web-player does need two separate updates, so that the
                    // position of the current track is retained, other clients also send a state
                    // update before they send the volume update
                    if let Err(why) = self.notify().await {
                        error!("error updating connect state for volume update: {why}")
                    }
                },
                // context resolver handling, the idea/reason behind it the following:
                //
                // when we request a context that has multiple pages (for example an artist)
                // resolving all pages at once can take around ~1-30sec, when we resolve
                // everything at once that would block our main loop for that time
                //
                // to circumvent this behavior, we request each context separately here and
                // finish after we received our last item of a type
                next_context = async {
                    self.context_resolver.get_next_context(|| {
                        // Sending local file URIs to this endpoint results in a Bad Request status.
                        // It's likely appropriate to filter them out anyway; Spotify's backend
                        // has no knowledge about these tracks and so can't do anything with them.
                        self.connect_state.recent_track_uris()
                            .into_iter()
                            .filter(|t| !t.starts_with("spotify:local"))
                            .collect::<Vec<_>>()
                    }).await
                }, if allow_context_resolving && self.context_resolver.has_next() => {
                    let update_state = self.handle_next_context(next_context);
                    if update_state {
                        if let Err(why) = self.notify().await {
                            error!("update after context resolving failed: {why}")
                        }
                    }
                },
                else => break
            }
        }

        if !self.shutdown && self.connect_state.is_active() {
            warn!("unexpected shutdown");
            if let Err(why) = self.handle_disconnect().await {
                error!("error during disconnecting: {why}")
            }
        }

        // this should clear the active session id, leaving an empty state
        if let Err(why) = self.session.spclient().delete_connect_state_request().await {
            error!("error during connect state deletion: {why}")
        };

        self.session.dealer().close().await;
    }

    fn handle_next_context(&mut self, next_context: Result<Context, Error>) -> bool {
        let next_context = match next_context {
            Err(why) => {
                self.context_resolver.mark_next_unavailable();
                self.context_resolver.remove_used_and_invalid();
                error!("{why}");
                return false;
            }
            Ok(ctx) => ctx,
        };

        debug!("handling next context {:?}", next_context.uri);

        match self
            .context_resolver
            .apply_next_context(&mut self.connect_state, next_context)
        {
            Ok(remaining) => {
                if let Some(remaining) = remaining {
                    self.context_resolver.add_list(remaining)
                }
            }
            Err(why) => {
                error!("{why}")
            }
        }

        let update_state = if self
            .context_resolver
            .try_finish(&mut self.connect_state, &mut self.transfer_state)
        {
            self.add_autoplay_resolving_when_required();
            true
        } else {
            false
        };

        self.context_resolver.remove_used_and_invalid();
        update_state
    }

    // todo: is the time_delta still necessary?
    fn now_ms(&self) -> i64 {
        let dur = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap_or_else(|err| err.duration());

        dur.as_millis() as i64 + 1000 * self.session.time_delta()
    }

    /// Tells the observer what this device is doing.
    fn tell_own(&self) {
        if let Some(observer) = &self.observer {
            let _ = observer.send(SpircNews::Own {
                active: self.connect_state.is_active(),
                device: Box::new(self.connect_state.device_info().clone()),
                player: Box::new(self.connect_state.player().clone()),
            });
        }
    }

    fn tell_cluster(&self, cluster: &Cluster) {
        if let Some(observer) = &self.observer {
            let _ = observer.send(SpircNews::Cluster(Box::new(cluster.clone())));
        }
    }

    async fn handle_command(&mut self, cmd: SpircCommand) -> Result<(), Error> {
        trace!("Received SpircCommand::{cmd:?}");
        match cmd {
            SpircCommand::Run(command, done) => {
                let starts = matches!(*command, Command::Play(_) | Command::Transfer(_));
                let outcome = if starts || self.connect_state.is_active() {
                    self.handle_endpoint(*command).await
                } else {
                    Err(SpircError::NotActive.into())
                };
                // the change is there before the caller hears that it was made
                self.connect_state.set_status(&self.play_status);
                self.tell_own();
                let _ = done.send(outcome);
                return Ok(());
            }
            SpircCommand::Shutdown => {
                trace!("Received SpircCommand::Shutdown");
                self.handle_pause();
                // Rustify: set first, without a network the goodbye fails and the loop ran on for ever
                self.shutdown = true;
                if let Some(rx) = self.commands.as_mut() {
                    rx.close()
                }
                return self.handle_disconnect().await;
            }
            SpircCommand::SetVolume(volume) => {
                // Rustify: whether active or not; the others hear of it once it stays where it is
                self.set_volume(volume);
                self.tell_own();
                return Ok(());
            }
            SpircCommand::Silence => {
                self.connect_state.silence();
                if self.connect_state.is_active() {
                    self.handle_pause();
                    if let Err(why) = self.handle_disconnect().await {
                        warn!("failed to hand over the playback: {why}")
                    }
                }
                // also without a network: what is told next time is right
                let told = self.connect_state.notify_new_device_appeared(&self.session);
                return told.await.map(|_| ());
            }
            SpircCommand::Transfer(request) if !self.connect_state.is_active() => {
                let device_id = self.session.device_id();
                self.session
                    .spclient()
                    .transfer(device_id, device_id, request.as_ref())
                    .await?;
                return Ok(());
            }
            SpircCommand::Activate if !self.connect_state.is_active() => {
                trace!("Received SpircCommand::{cmd:?}");
                self.handle_activate();
                return self.notify().await;
            }
            SpircCommand::Transfer(..) | SpircCommand::Activate => {
                warn!("SpircCommand::{cmd:?} will be ignored while already active")
            }
            _ if !self.connect_state.is_active() => {
                warn!("SpircCommand::{cmd:?} will be ignored while Not Active")
            }
            SpircCommand::Disconnect { pause } => {
                if pause {
                    self.handle_pause()
                }
                return self.handle_disconnect().await;
            }
            SpircCommand::Play => self.handle_play(),
            SpircCommand::PlayPause => self.handle_play_pause(),
            SpircCommand::Pause => self.handle_pause(),
            SpircCommand::Prev => self.handle_prev()?,
            SpircCommand::Next => self.handle_next(None)?,
            SpircCommand::VolumeUp => self.handle_volume_up(),
            SpircCommand::VolumeDown => self.handle_volume_down(),
            SpircCommand::Shuffle(shuffle) => self.handle_shuffle(shuffle)?,
            SpircCommand::Repeat(repeat) => self.handle_repeat_context(repeat)?,
            SpircCommand::RepeatTrack(repeat) => self.handle_repeat_track(repeat),
            SpircCommand::SetPosition(position) => self.handle_seek(position),
            SpircCommand::Load(command) => {
                self.handle_load(command, None, SkipTo::default()).await?
            }
        };

        self.notify().await
    }

    fn handle_player_event(&mut self, event: PlayerEvent) -> Result<(), Error> {
        if let PlayerEvent::TrackChanged { audio_item } = event {
            self.connect_state.update_duration(audio_item.duration_ms);
            self.update_state = true;
            return Ok(());
        }

        // update play_request_id
        if let PlayerEvent::PlayRequestIdChanged { play_request_id } = event {
            self.play_request_id = Some(play_request_id);
            return Ok(());
        }

        let is_current_track = matches! {
            (event.get_play_request_id(), self.play_request_id),
            (Some(event_id), Some(current_id)) if event_id == current_id
        };

        // we only process events if the play_request_id matches. If it doesn't, it is
        // an event that belongs to a previous track and only arrives now due to a race
        // condition. In this case we have updated the state already and don't want to
        // mess with it.
        if !is_current_track {
            return Ok(());
        }

        match event {
            PlayerEvent::EndOfTrack { .. } => {
                self.ended_uri = Some(self.connect_state.current_track(|t| t.uri.clone()));
                let next_track = self
                    .connect_state
                    .repeat_track()
                    .then(|| self.connect_state.current_track(|t| t.uri.clone()));

                self.handle_next(next_track)?
            }
            PlayerEvent::Loading { .. } => match self.play_status {
                SpircPlayStatus::LoadingPlay { position_ms } => {
                    self.connect_state
                        .update_position(position_ms, self.now_ms());
                    trace!("==> LoadingPlay");
                }
                SpircPlayStatus::LoadingPause { position_ms } => {
                    self.connect_state
                        .update_position(position_ms, self.now_ms());
                    trace!("==> LoadingPause");
                }
                _ => {
                    self.connect_state.update_position(0, self.now_ms());
                    trace!("==> Loading");
                }
            },
            PlayerEvent::Seeked { position_ms, .. } => {
                trace!("==> Seeked");
                self.connect_state
                    .update_position(position_ms, self.now_ms())
            }
            PlayerEvent::Playing { position_ms, .. }
            | PlayerEvent::PositionCorrection { position_ms, .. } => {
                trace!("==> Playing");
                self.unavailable = 0;
                self.tell_halted(None);
                let new_nominal_start_time = self.now_ms() - position_ms as i64;
                match self.play_status {
                    SpircPlayStatus::Playing {
                        ref mut nominal_start_time,
                        ..
                    } => {
                        if (*nominal_start_time - new_nominal_start_time).abs() > 100 {
                            *nominal_start_time = new_nominal_start_time;
                            self.connect_state
                                .update_position(position_ms, self.now_ms());
                        } else {
                            return Ok(());
                        }
                    }
                    SpircPlayStatus::LoadingPlay { .. } | SpircPlayStatus::LoadingPause { .. } => {
                        self.connect_state
                            .update_position(position_ms, self.now_ms());
                        self.play_status = SpircPlayStatus::Playing {
                            nominal_start_time: new_nominal_start_time,
                            preloading_of_next_track_triggered: false,
                        };
                    }
                    _ => return Ok(()),
                }
            }
            PlayerEvent::Paused {
                position_ms: new_position_ms,
                ..
            } => {
                trace!("==> Paused");
                match self.play_status {
                    SpircPlayStatus::Paused { .. } | SpircPlayStatus::Playing { .. } => {
                        self.connect_state
                            .update_position(new_position_ms, self.now_ms());
                        self.play_status = SpircPlayStatus::Paused {
                            position_ms: new_position_ms,
                            preloading_of_next_track_triggered: false,
                        };
                    }
                    SpircPlayStatus::LoadingPlay { .. } | SpircPlayStatus::LoadingPause { .. } => {
                        self.connect_state
                            .update_position(new_position_ms, self.now_ms());
                        self.play_status = SpircPlayStatus::Paused {
                            position_ms: new_position_ms,
                            preloading_of_next_track_triggered: false,
                        };
                    }
                    _ => return Ok(()),
                }
            }
            PlayerEvent::Stopped { .. } => {
                trace!("==> Stopped");
                match self.play_status {
                    SpircPlayStatus::Stopped => return Ok(()),
                    _ => self.play_status = SpircPlayStatus::Stopped,
                }
            }
            PlayerEvent::TimeToPreloadNextTrack { .. } => {
                self.handle_preload_next_track();
                return Ok(());
            }
            PlayerEvent::Unavailable { track_id, .. } => {
                let is_current =
                    self.connect_state.current_track(|t| &t.uri) == &track_id.to_uri()?;
                self.unavailable += 1;
                if let Err(why) = self.handle_unavailable(&track_id) {
                    warn!("nothing to go on with after an unavailable track: {why}");
                }
                match self.reason_to_halt() {
                    Some(reason) if is_current => self.halt(reason),
                    None if is_current => self.handle_next(None)?,
                    _ => (),
                }
            }
            _ => return Ok(()),
        }

        self.update_state = true;
        Ok(())
    }

    async fn handle_connection_id_update(&mut self, connection_id: String) -> Result<(), Error> {
        trace!("Received connection ID update: {connection_id:?}");
        self.session.set_connection_id(&connection_id);

        let cluster = match self
            .connect_state
            .notify_new_device_appeared(&self.session)
            .await
        {
            Ok(res) => Cluster::parse_from_bytes(&res).ok(),
            Err(why) => {
                error!("{why:?}");
                None
            }
        }
        .ok_or(SpircError::FailedDealerSetup)?;
        self.tell_cluster(&cluster);
        self.tell_own();

        debug!(
            "successfully put connect state for {} with connection-id {connection_id}",
            self.session.device_id()
        );

        self.connect_established = true;

        let same_session = cluster.player_state.session_id == self.session.session_id()
            || cluster.player_state.session_id.is_empty();
        if !cluster.active_device_id.is_empty() || !same_session {
            info!(
                "active device is <{}> with session <{}>",
                cluster.active_device_id, cluster.player_state.session_id
            );
            return Ok(());
        } else if cluster.transfer_data.is_empty() {
            debug!("got empty transfer state, do nothing");
            return Ok(());
        } else {
            info!(
                "trying to take over control automatically, session_id: {}",
                cluster.player_state.session_id
            )
        }

        use protobuf::Message;

        match TransferState::parse_from_bytes(&cluster.transfer_data) {
            Ok(transfer_state) => self.handle_transfer(transfer_state)?,
            Err(why) => error!("failed to take over control: {why}"),
        }

        Ok(())
    }

    fn handle_user_attributes_update(&mut self, update: UserAttributesUpdate) {
        trace!("Received attributes update: {update:#?}");
        let attributes: UserAttributes = update
            .pairs
            .iter()
            .map(|(key, value)| (key.to_owned(), value.to_owned()))
            .collect();
        self.session.set_user_attributes(attributes)
    }

    fn handle_user_attributes_mutation(&mut self, mutation: UserAttributesMutation) {
        for attribute in mutation.fields.iter() {
            let key = &attribute.name;

            if key == "autoplay" && self.session.config().autoplay.is_some() {
                trace!("Autoplay override active. Ignoring mutation.");
                continue;
            }

            if let Some(old_value) = self.session.user_data().attributes.get(key) {
                let new_value = match old_value.as_ref() {
                    "0" => "1",
                    "1" => "0",
                    _ => old_value,
                };
                self.session.set_user_attribute(key, new_value);

                trace!("Received attribute mutation, {key} was {old_value} is now {new_value}");

                if key == "filter-explicit-content" && new_value == "1" {
                    self.player
                        .emit_filter_explicit_content_changed_event(matches!(new_value, "1"));
                }

                if key == "autoplay" && old_value != new_value {
                    self.player
                        .emit_auto_play_changed_event(matches!(new_value, "1"));

                    self.add_autoplay_resolving_when_required()
                }
            } else {
                trace!("Received attribute mutation for {key} but key was not found!");
            }
        }
    }

    async fn handle_cluster_update(
        &mut self,
        mut cluster_update: ClusterUpdate,
    ) -> Result<(), Error> {
        let reason = cluster_update.update_reason.enum_value();

        let device_ids = cluster_update.devices_that_changed.join(", ");
        debug!(
            "cluster update: {reason:?} from {device_ids}, active device: {}",
            cluster_update.cluster.active_device_id
        );

        if let Some(cluster) = cluster_update.cluster.take() {
            self.tell_cluster(&cluster);
            // Rustify: right after this device took over, states still arrive from before that
            let outdated = self
                .active_from
                .is_none_or(|from| cluster.server_timestamp_ms < from);
            let became_inactive = self.connect_state.is_active()
                && !outdated
                && cluster.active_device_id != self.session.device_id();
            if became_inactive {
                info!("device became inactive");
                self.handle_disconnect().await?;
                self.handle_stop();
            } else if self.connect_state.is_active() {
                // fixme: workaround fix, because of missing information why it behaves like it does
                //  background: when another device sends a connect-state update, some player's position de-syncs
                //  tried: providing session_id, playback_id, track-metadata "track_player"
                self.update_state = true;
            }
        } else if self.connect_state.is_active() {
            self.connect_state.became_inactive(&self.session).await?;
        }

        Ok(())
    }

    async fn handle_connect_state_request(
        &mut self,
        (request, sender): RequestReply,
    ) -> Result<(), Error> {
        self.connect_state.set_last_command(request.clone());

        debug!(
            "handling: '{}' from {}",
            request.command, request.sent_by_device_id
        );

        let response = match self.handle_request(request).await {
            Ok(_) => Reply::Success,
            Err(why) => {
                error!("failed to handle request: {why}");
                Reply::Failure
            }
        };

        sender.send(response).map_err(Into::into)
    }

    async fn handle_request(&mut self, request: Request) -> Result<(), Error> {
        self.handle_endpoint(request.command).await
    }

    async fn handle_endpoint(&mut self, command: Command) -> Result<(), Error> {
        use Command::*;

        match command {
            // errors and unknown commands
            Transfer(transfer) if transfer.data.is_none() => {
                warn!("transfer endpoint didn't contain any data to transfer");
                Err(SpircError::NoData)?
            }
            Unknown(unknown) => Err(SpircError::UnknownEndpoint(unknown))?,
            // implicit update of the connect_state
            UpdateContext(update_context) => {
                if matches!(update_context.context.uri, Some(ref uri) if uri != self.connect_state.context_uri())
                {
                    debug!(
                        "ignoring context update for <{:?}>, because it isn't the current context <{}>",
                        update_context.context.uri,
                        self.connect_state.context_uri()
                    )
                } else {
                    self.context_resolver.add(ResolveContext::from_context(
                        update_context.context,
                        ContextType::Default,
                        ContextAction::Replace,
                    ))
                }
                return Ok(());
            }
            // modification and update of the connect_state
            Transfer(transfer) => {
                self.handle_transfer(transfer.data.expect("by condition checked"))?;
                return self.notify().await;
            }
            Play(mut play) => {
                let context = match play.context.uri {
                    Some(s) => PlayContext::Uri(s),
                    None if !play.context.pages.is_empty() => PlayContext::Tracks(
                        play.context
                            .pages
                            .iter()
                            .cloned()
                            .flat_map(|p| p.tracks)
                            .flat_map(|t| t.uri)
                            .collect(),
                    ),
                    None => Err(SpircError::NoUri("context"))?,
                };

                let context_options = play
                    .options
                    .player_options_override
                    .map(Into::into)
                    .map(LoadContextOptions::Options);

                let fallback = play.options.skip_to.clone().unwrap_or_default();

                self.handle_load(
                    LoadRequest {
                        context,
                        options: LoadRequestOptions {
                            start_playing: !play.options.initially_paused.unwrap_or_default(),
                            seek_to: play.options.seek_to.unwrap_or_default(),
                            playing_track: play.options.skip_to.and_then(|s| s.try_into().ok()),
                            context_options,
                        },
                    },
                    play.context.pages.pop(),
                    fallback,
                )
                .await?;

                self.connect_state.set_origin(play.play_origin)
            }
            Pause(_) => self.handle_pause(),
            SeekTo(seek_to) => {
                // for some reason the position is stored in value, not in position
                trace!("seek to {seek_to:?}");
                self.handle_seek(seek_to.value)
            }
            SetShufflingContext(shuffle) => self.handle_shuffle(shuffle.value)?,
            SetRepeatingContext(repeat_context) => {
                self.handle_repeat_context(repeat_context.value)?
            }
            SetRepeatingTrack(repeat_track) => self.handle_repeat_track(repeat_track.value),
            AddToQueue(add_to_queue) => self.connect_state.add_to_queue(add_to_queue.track, true),
            SetQueue(set_queue) => self.connect_state.handle_set_queue(set_queue),
            SetOptions(set_options) => {
                if let Some(repeat_context) = set_options.repeating_context {
                    self.handle_repeat_context(repeat_context)?
                }

                if let Some(repeat_track) = set_options.repeating_track {
                    self.handle_repeat_track(repeat_track)
                }

                let shuffle = set_options.shuffling_context;
                if let Some(shuffle) = shuffle {
                    self.handle_shuffle(shuffle)?;
                }
            }
            SkipNext(skip_next) => match skip_next.track {
                // Rustify: goes to the entry named, by its uid if it has one
                Some(track) if !track.uri.is_empty() => self.handle_skip_to(&track)?,
                _ => self.handle_next(None)?,
            },
            SkipPrev(_) => self.handle_prev()?,
            Resume(_) if matches!(self.play_status, SpircPlayStatus::Stopped) => {
                self.load_track(true, 0)?
            }
            Resume(_) => self.handle_play(),
        }

        self.update_state = true;
        Ok(())
    }

    fn handle_transfer(&mut self, mut transfer: TransferState) -> Result<(), Error> {
        let mut ctx_uri = match transfer.current_session.context.uri {
            None => Err(SpircError::NoUri("transfer context"))?,
            // can apparently happen when a state is transferred and was started with "uris" via the api
            Some(ref uri) if uri == "-" || uri.is_empty() => None,
            Some(ref uri) => Some(uri.clone()),
        };

        self.connect_state.reset_context(
            ctx_uri
                .as_deref()
                .map(ResetContext::WhenDifferent)
                .unwrap_or(ResetContext::Completely),
        );

        match self.connect_state.current_track_from_transfer(&transfer) {
            Err(why) => warn!("didn't find initial track: {why}"),
            Ok(track) => {
                debug!("found initial track <{}>", track.uri);
                self.connect_state.set_track(track)
            }
        };

        let autoplay = self.connect_state.current_track(|t| t.is_autoplay());
        if autoplay {
            ctx_uri = ctx_uri.map(|c| c.replace("station:", ""));
        }

        let fallback = self.connect_state.current_track(|t| &t.uri).clone();
        let load_from_context_uri = ctx_uri.is_some();

        match ctx_uri {
            Some(ref uri) => {
                self.context_resolver.add(ResolveContext::from_uri(
                    uri.clone(),
                    &fallback,
                    ContextType::Default,
                    ContextAction::Replace,
                ));
            }
            None => {
                let all_tracks = transfer
                    .current_session
                    .context
                    .pages
                    .iter()
                    .cloned()
                    .flat_map(|p| p.tracks)
                    .collect::<Vec<_>>();

                if !all_tracks.is_empty() {
                    self.load_context_from_tracks(all_tracks)?;
                } else {
                    warn!(
                        "tried to transfer with an invalid state, using fallback as ctx_uri ({fallback})"
                    );
                    ctx_uri = Some(fallback.clone())
                }
            }
        };

        self.handle_activate();

        let timestamp = self.now_ms();
        let state = &mut self.connect_state;
        state.handle_initial_transfer(&mut transfer, ctx_uri.clone());

        // adjust active context, so resolve knows for which context it should set up the state
        state.active_context = if autoplay {
            ContextType::Autoplay
        } else {
            ContextType::Default
        };

        // update position if the track continued playing
        let transfer_timestamp = transfer.playback.timestamp.unwrap_or_default();
        let position = match transfer.playback.position_as_of_timestamp {
            Some(position) if transfer.playback.is_paused.unwrap_or_default() => position.into(),
            // update position if the track continued playing
            Some(position) if position > 0 => {
                let time_since_position_update = timestamp - transfer_timestamp;
                i64::from(position) + time_since_position_update
            }
            _ => 0,
        };

        let is_playing = !transfer.playback.is_paused();

        if self.connect_state.current_track(|t| t.is_autoplay()) || autoplay {
            if let Some(ctx_uri) = ctx_uri {
                debug!("currently in autoplay context, async resolving autoplay for {ctx_uri}");
                self.context_resolver.add(ResolveContext::from_uri(
                    ctx_uri,
                    fallback,
                    ContextType::Autoplay,
                    ContextAction::Replace,
                ))
            } else {
                warn!("couldn't resolve autoplay context without a context uri");
            }
        }

        if load_from_context_uri {
            self.transfer_state = Some(transfer);
        } else {
            match self.connect_state.get_context(ContextType::Default) {
                Err(why) => {
                    warn!("continuing transfer in an unknown state. {why}");
                    self.transfer_state = Some(transfer);
                }
                Ok(ctx) => {
                    let idx = ConnectState::find_index_in_context(ctx, |pt| {
                        self.connect_state.current_track(|t| pt.uri == t.uri)
                    })?;
                    self.connect_state.reset_playback_to_position(Some(idx))?;
                }
            }
        }

        self.load_track(is_playing, position.try_into()?)
    }

    async fn handle_disconnect(&mut self) -> Result<(), Error> {
        self.context_resolver.clear();

        self.play_status = SpircPlayStatus::Stopped {};
        self.connect_state
            .update_position_in_relation(self.now_ms());
        // Rustify: inactive in any case, also when the others cannot be told
        let notified = self.notify().await;

        let told = self.connect_state.became_inactive(&self.session).await;
        self.active_from = None;
        self.tell_own();

        self.player
            .emit_session_disconnected_event(self.session.connection_id(), self.session.username());

        notified.and(told.map(|_| ()))
    }

    fn handle_stop(&mut self) {
        self.player.stop();
        self.connect_state.update_position(0, self.now_ms());
        self.connect_state.clear_next_tracks();

        if let Err(why) = self.connect_state.reset_playback_to_position(None) {
            warn!("failed filling up next_track during stopping: {why}")
        }
    }

    fn handle_activate(&mut self) {
        if !self.connect_state.is_active() {
            self.active_from = None;
        }
        self.connect_state.set_active(true);
        self.player
            .emit_session_connected_event(self.session.connection_id(), self.session.username());
        self.player.emit_session_client_changed_event(
            self.session.client_id(),
            self.session.client_name(),
            self.session.client_brand_name(),
            self.session.client_model_name(),
        );

        self.player
            .emit_volume_changed_event(self.connect_state.device_info().volume as u16);

        self.player
            .emit_auto_play_changed_event(self.session.autoplay());

        self.player
            .emit_filter_explicit_content_changed_event(self.session.filter_explicit_content());

        self.player
            .emit_shuffle_changed_event(self.connect_state.shuffling_context());

        self.player.emit_repeat_changed_event(
            self.connect_state.repeat_context(),
            self.connect_state.repeat_track(),
        );
    }

    async fn handle_load(
        &mut self,
        cmd: LoadRequest,
        page: Option<ContextPage>,
        fallback: SkipTo,
    ) -> Result<(), Error> {
        // Rustify: the list is asked for before anything is changed. If Spotify does not give it, what
        // is playing plays on, and the caller hears why.
        let mut resolved = match cmd.context {
            PlayContext::Uri(ref uri) => {
                let autoplay = matches!(cmd.context_options, Some(LoadContextOptions::Autoplay));
                self.resolve_for_load(uri, page.as_ref(), autoplay).await?
            }
            PlayContext::Tracks(_) => None,
        };
        if !self.connect_state.is_active() {
            self.handle_activate()
        }

        self.connect_state
            .reset_context(if let PlayContext::Uri(ref uri) = cmd.context {
                ResetContext::WhenDifferent(uri)
            } else {
                ResetContext::Completely
            });

        self.connect_state.reset_options();

        let autoplay = matches!(cmd.context_options, Some(LoadContextOptions::Autoplay));
        match cmd.context {
            PlayContext::Uri(_) => {
                self.connect_state.set_active_context(if autoplay {
                    ContextType::Autoplay
                } else {
                    ContextType::Default
                });
                if let Some(context) = resolved.take() {
                    self.handle_next_context(Ok(context));
                }
            }
            PlayContext::Tracks(tracks) => self.load_context_from_tracks(tracks)?,
        }

        let cmd_options = cmd.options;

        self.connect_state.set_active_context(ContextType::Default);

        // for play commands with skip by uid, the context of the command contains
        // tracks with uri and uid, so we merge the new context with the resolved/existing context
        self.connect_state.merge_context(page);

        // load here, so that we clear the queue only after we definitely retrieved a new context
        self.connect_state.clear_next_tracks();
        self.connect_state.clear_restrictions();

        debug!("play track <{:?}>", cmd_options.playing_track);

        // Rustify: a long list comes in several pages, and the track may be on a later one
        for _ in 0..MORE_PAGES {
            let Some(uri) = fallback.track_uri.as_deref().filter(|uri| !uri.is_empty()) else {
                break;
            };
            let ctx = self.connect_state.get_context(ContextType::Default)?;
            let is_there = ctx.tracks.iter().any(|t| t.uri == uri);
            if is_there || !self.context_resolver.has_next() {
                break;
            }
            let context = self.context_resolver.get_next_context(Vec::new).await;
            self.handle_next_context(context);
        }
        self.connect_state.clear_next_tracks();

        let index = match cmd_options.playing_track {
            None => None,
            Some(ref playing_track) => Some(match playing_track {
                PlayingTrack::Index(i) => Ok(*i as usize),
                PlayingTrack::Uri(uri) => {
                    let ctx = self.connect_state.get_context(ContextType::Default)?;
                    ConnectState::find_index_in_context(ctx, |t| &t.uri == uri)
                }
                PlayingTrack::Uid(uid) => {
                    let ctx = self.connect_state.get_context(ContextType::Default)?;
                    ConnectState::find_index_in_context(ctx, |t| &t.uid == uid)
                }
            }),
        }
        .map(|i| {
            i.unwrap_or_else(|why| {
                warn!(
                    "Failed to resolve index by {:?}, using fallback: {fallback:?} (Error: {why})",
                    cmd_options.playing_track
                );
                self.connect_state.fallback_index(&fallback)
            })
        });

        if let Some(LoadContextOptions::Options(ref options)) = cmd_options.context_options {
            debug!(
                "loading with shuffle: <{}>, repeat track: <{}> context: <{}>",
                options.shuffle, options.repeat, options.repeat_track
            );

            self.connect_state.set_shuffle(options.shuffle);
            self.connect_state.set_repeat_context(options.repeat);
            self.connect_state.set_repeat_track(options.repeat_track);
        }

        if matches!(cmd_options.context_options, Some(LoadContextOptions::Options(ref o)) if o.shuffle)
        {
            if let Some(index) = index {
                self.connect_state.set_current_track(index)?;
            } else {
                self.connect_state.set_current_track_random()?;
            }

            if self.context_resolver.has_next() {
                self.connect_state.update_queue_revision()
            } else {
                self.connect_state.shuffle_new()?;
                self.add_autoplay_resolving_when_required();
            }
        } else {
            self.connect_state
                .set_current_track(index.unwrap_or_default())?;
            self.connect_state.reset_playback_to_position(index)?;
            self.add_autoplay_resolving_when_required();
        }

        // Rustify: the track asked for plays even if the list does not (or no longer) have it
        self.connect_state.ensure_current(&fallback)?;

        if self.connect_state.current_track(MessageField::is_some) {
            self.load_track(cmd_options.start_playing, cmd_options.seek_to)?;
        } else {
            info!("No active track, stopping");
            self.handle_stop()
        }

        Ok(())
    }

    /// Rustify: asks Spotify for the list `handle_load` is about to play, without changing anything yet.
    /// None if it is the one already there.
    async fn resolve_for_load(
        &mut self,
        context_uri: &str,
        page: Option<&ContextPage>,
        autoplay: bool,
    ) -> Result<Option<Context>, Error> {
        let update_context = if autoplay {
            ContextType::Autoplay
        } else {
            ContextType::Default
        };

        let fallback = match page {
            // check that the uri is valid or the page has a valid uri that can be used
            Some(page) => match ConnectState::find_valid_uri(Some(context_uri), Some(page)) {
                Some(ctx_uri) => ctx_uri,
                None => return Err(SpircError::InvalidUri(context_uri.to_string()).into()),
            },
            // when there is no page, the uri should be valid
            None => context_uri,
        };

        let is_there = self.connect_state.get_context(update_context).is_ok();
        if is_there && self.connect_state.context_uri() == context_uri && fallback == context_uri {
            debug!("context <{context_uri}> didn't change, no resolving required");
            return Ok(None);
        }

        debug!("resolving context for load command");
        self.context_resolver.clear();
        self.context_resolver.add_again(ResolveContext::from_uri(
            context_uri,
            fallback,
            update_context,
            ContextAction::Replace,
        ));
        let context = self.context_resolver.get_next_context(Vec::new).await;
        match context {
            Ok(context) if context.pages.iter().any(|page| !page.tracks.is_empty()) => {
                Ok(Some(context))
            }
            Ok(_) => {
                self.context_resolver.clear();
                Err(SpircError::EmptyContext.into())
            }
            Err(why) => {
                self.context_resolver.clear();
                Err(why)
            }
        }
    }

    fn load_context_from_tracks(&mut self, tracks: impl Into<ContextPage>) -> Result<(), Error> {
        const WEB_API_URI: &str = "spotify:web-api";
        let ctx = Context {
            // by providing values for uri/url the player in the official client's isn't frozen
            uri: Some(WEB_API_URI.into()),
            url: Some(format!("context://{WEB_API_URI}")),
            pages: vec![tracks.into()],
            ..Default::default()
        };

        let _ = self
            .connect_state
            .update_context(ctx, ContextType::Default)?;

        Ok(())
    }

    fn handle_play(&mut self) {
        match self.play_status {
            SpircPlayStatus::Paused {
                position_ms,
                preloading_of_next_track_triggered,
            } => {
                self.player.play();
                self.connect_state
                    .update_position(position_ms, self.now_ms());
                self.play_status = SpircPlayStatus::Playing {
                    nominal_start_time: self.now_ms() - position_ms as i64,
                    preloading_of_next_track_triggered,
                };
            }
            SpircPlayStatus::LoadingPause { position_ms } => {
                self.player.play();
                self.play_status = SpircPlayStatus::LoadingPlay { position_ms };
            }
            _ => return,
        }

        // Synchronize the volume from the mixer. This is useful on
        // systems that can switch sources from and back to librespot.
        let current_volume = self.mixer.volume();
        self.set_volume(current_volume);
    }

    fn handle_play_pause(&mut self) {
        match self.play_status {
            SpircPlayStatus::Paused { .. } | SpircPlayStatus::LoadingPause { .. } => {
                self.handle_play()
            }
            SpircPlayStatus::Playing { .. } | SpircPlayStatus::LoadingPlay { .. } => {
                self.handle_pause()
            }
            _ => (),
        }
    }

    fn handle_pause(&mut self) {
        match self.play_status {
            SpircPlayStatus::Playing {
                nominal_start_time,
                preloading_of_next_track_triggered,
            } => {
                self.player.pause();
                let position_ms = (self.now_ms() - nominal_start_time) as u32;
                self.connect_state
                    .update_position(position_ms, self.now_ms());
                self.play_status = SpircPlayStatus::Paused {
                    position_ms,
                    preloading_of_next_track_triggered,
                };
            }
            SpircPlayStatus::LoadingPlay { position_ms } => {
                self.player.pause();
                self.play_status = SpircPlayStatus::LoadingPause { position_ms };
            }
            _ => (),
        }
    }

    fn handle_seek(&mut self, position_ms: u32) {
        let duration = self.connect_state.player().duration;
        if i64::from(position_ms) > duration {
            warn!("tried to seek to {position_ms}ms of {duration}ms");
            return;
        }

        self.connect_state
            .update_position(position_ms, self.now_ms());
        self.player.seek(position_ms);
        let now = self.now_ms();
        match self.play_status {
            SpircPlayStatus::Stopped => (),
            SpircPlayStatus::LoadingPause {
                position_ms: ref mut position,
            }
            | SpircPlayStatus::LoadingPlay {
                position_ms: ref mut position,
            }
            | SpircPlayStatus::Paused {
                position_ms: ref mut position,
                ..
            } => *position = position_ms,
            SpircPlayStatus::Playing {
                ref mut nominal_start_time,
                ..
            } => *nominal_start_time = now - position_ms as i64,
        };
    }

    fn handle_shuffle(&mut self, shuffle: bool) -> Result<(), Error> {
        self.player.emit_shuffle_changed_event(shuffle);
        self.connect_state.handle_shuffle(shuffle)
    }

    fn handle_repeat_context(&mut self, repeat: bool) -> Result<(), Error> {
        self.player
            .emit_repeat_changed_event(repeat, self.connect_state.repeat_track());
        self.connect_state.handle_set_repeat_context(repeat)
    }

    fn handle_repeat_track(&mut self, repeat: bool) {
        self.player
            .emit_repeat_changed_event(self.connect_state.repeat_context(), repeat);
        self.connect_state.set_repeat_track(repeat);
    }

    fn handle_preload_next_track(&mut self) {
        // Requests the player thread to preload the next track
        match self.play_status {
            SpircPlayStatus::Paused {
                ref mut preloading_of_next_track_triggered,
                ..
            }
            | SpircPlayStatus::Playing {
                ref mut preloading_of_next_track_triggered,
                ..
            } => {
                *preloading_of_next_track_triggered = true;
            }
            _ => (),
        }

        if let Some(track_id) = self.connect_state.preview_next_track() {
            self.player.preload(track_id);
        }
    }

    // Mark unavailable tracks so we can skip them later
    fn handle_unavailable(&mut self, track_id: &SpotifyUri) -> Result<(), Error> {
        self.connect_state.mark_unavailable(track_id)?;
        // Rustify: every try asks Spotify for another key; it is not asked for the whole list
        if self.reason_to_halt().is_none() {
            self.handle_preload_next_track();
        }

        Ok(())
    }

    fn add_autoplay_resolving_when_required(&mut self) {
        let require_load_new = !self
            .connect_state
            .has_next_tracks(Some(CONTEXT_FETCH_THRESHOLD))
            && self.session.autoplay()
            && !self.connect_state.context_uri().is_empty();

        if !require_load_new {
            return;
        }

        let current_context = self.connect_state.context_uri();
        let fallback = self.connect_state.current_track(|t| &t.uri);

        let has_tracks = self
            .connect_state
            .get_context(ContextType::Autoplay)
            .map(|c| !c.tracks.is_empty())
            .unwrap_or_default();

        let resolve = ResolveContext::from_uri(
            current_context,
            fallback,
            ContextType::Autoplay,
            if has_tracks {
                ContextAction::Append
            } else {
                ContextAction::Replace
            },
        );

        self.context_resolver.add(resolve);
    }

    /// Rustify: goes to an entry of what comes next
    fn handle_skip_to(&mut self, track: &ProvidedTrack) -> Result<(), Error> {
        let continue_playing = self.connect_state.is_playing();
        self.connect_state.skip_to(&track.uri, &track.uid)?;
        self.add_autoplay_resolving_when_required();
        self.load_track(continue_playing, 0)
    }

    /// Rustify: stops after several tracks in a row could not be loaded. The one that was up next stays
    /// where it is, so that resuming tries it again.
    fn halt(&mut self, reason: Halt) {
        warn!(
            "stopping after {} tracks in a row: {reason:?}",
            self.unavailable
        );
        // it is most likely not about these tracks, they are worth another try later
        self.connect_state.forgive_unavailable(self.unavailable);
        self.play_request_id = None;
        self.player.stop();
        self.play_status = SpircPlayStatus::Stopped;
        self.connect_state.update_position(0, self.now_ms());
        self.tell_halted(Some(reason));
    }

    fn reason_to_halt(&self) -> Option<Halt> {
        reason_to_halt(self.session.audio_key().refused(), self.unavailable)
    }

    fn tell_halted(&mut self, halted: Option<Halt>) {
        if self.halted != halted {
            self.halted = halted;
            if let Some(observer) = &self.observer {
                let _ = observer.send(SpircNews::Halted(halted));
            }
        }
    }

    fn handle_next(&mut self, track_uri: Option<String>) -> Result<(), Error> {
        let continue_playing = self.connect_state.is_playing();

        let current_uri = self.connect_state.current_track(|t| &t.uri);
        let mut has_next_track =
            matches!(track_uri, Some(ref track_uri) if current_uri == track_uri);

        // Rustify: only ever asked for the current track or for whatever is next. Looking for a track
        // that is not in the queue never ended; see `handle_skip_to`.
        if !has_next_track {
            has_next_track = self.connect_state.next_track()?.is_some();
        };

        if has_next_track {
            self.add_autoplay_resolving_when_required();
            self.load_track(continue_playing, 0)
        } else {
            info!("Not playing next track because there are no more tracks left in queue.");
            self.handle_stop();
            Ok(())
        }
    }

    fn handle_prev(&mut self) -> Result<(), Error> {
        // Previous behaves differently based on the position
        // Under 3s it goes to the previous song (starts playing)
        // Over 3s it seeks to zero (retains previous play status)
        // Rustify: with nothing before it the track starts over; the playback used to stop
        if self.position() < 3000 && self.connect_state.has_prev_track() {
            let repeat_context = self.connect_state.repeat_context();
            match self.connect_state.prev_track()? {
                None if repeat_context => self.connect_state.reset_playback_to_position(None)?,
                None => {
                    self.connect_state.reset_playback_to_position(None)?;
                    self.handle_stop()
                }
                Some(_) => self.load_track(self.connect_state.is_playing(), 0)?,
            }
        } else {
            self.handle_seek(0);
        }

        Ok(())
    }

    fn handle_volume_up(&mut self) {
        let volume = (self.connect_state.device_info().volume as u16)
            .saturating_add(self.connect_state.volume_step_size);

        self.set_volume(volume);
    }

    fn handle_volume_down(&mut self) {
        let volume = (self.connect_state.device_info().volume as u16)
            .saturating_sub(self.connect_state.volume_step_size);

        self.set_volume(volume);
    }

    fn handle_playlist_modification(
        &mut self,
        playlist_modification_info: PlaylistModificationInfo,
    ) -> Result<(), Error> {
        let uri = playlist_modification_info
            .uri
            .ok_or(SpircError::NoUri("playlist modification"))?;
        let uri = String::from_utf8(uri)?;

        if self.connect_state.context_uri() != &uri {
            debug!(
                "ignoring playlist modification update for playlist <{uri}>, because it isn't the current context"
            );
            return Ok(());
        }

        debug!("playlist modification for current context: {uri}");
        self.context_resolver.add(ResolveContext::from_uri(
            uri,
            self.connect_state.current_track(|t| &t.uri),
            ContextType::Default,
            ContextAction::Replace,
        ));

        Ok(())
    }

    fn handle_session_update(&mut self, session_update: FallbackWrapper<SessionUpdate>) {
        // we know that this enum value isn't present in our current proto definitions, by that
        // the json parsing fails because the enum isn't known as proto representation
        const WBC: &str = "WIFI_BROADCAST_CHANGED";

        let mut session_update = match session_update {
            FallbackWrapper::Inner(update) => update,
            FallbackWrapper::Fallback(value) => {
                let fallback_inner = value.to_string();
                if fallback_inner.contains(WBC) {
                    log::debug!("Received SessionUpdate::{WBC}");
                } else {
                    log::warn!("SessionUpdate couldn't be parse correctly: {value:?}");
                }
                return;
            }
        };

        let reason = session_update.reason.enum_value();

        let mut session = match session_update.session.take() {
            None => return,
            Some(session) => session,
        };

        let active_device = session.host_active_device_id.take();
        if matches!(active_device, Some(ref device) if device == self.session.device_id()) {
            info!(
                "session update: <{:?}> for self, current session_id {}, new session_id {}",
                reason,
                self.session.session_id(),
                session.session_id
            );

            if self.session.session_id() != session.session_id {
                self.session.set_session_id(&session.session_id);
                self.connect_state.set_session_id(session.session_id);
            }
        } else {
            debug!("session update: <{reason:?}> from active session host: <{active_device:?}>");
        }

        // this seems to be used for jams or handling the current session_id
        //
        // handling this event was intended to keep the playback when other clients (primarily
        // mobile) connects, otherwise they would steel the current playback when there was no
        // session_id provided on the initial PutStateReason::NEW_DEVICE state update
        //
        // by generating an initial session_id from the get-go we prevent that behavior and
        // currently don't need to handle this event, might still be useful for later "jam" support
    }

    fn position(&mut self) -> u32 {
        match self.play_status {
            SpircPlayStatus::Stopped => 0,
            SpircPlayStatus::LoadingPlay { position_ms }
            | SpircPlayStatus::LoadingPause { position_ms }
            | SpircPlayStatus::Paused { position_ms, .. } => position_ms,
            SpircPlayStatus::Playing {
                nominal_start_time, ..
            } => (self.now_ms() - nominal_start_time) as u32,
        }
    }

    fn load_track(&mut self, start_playing: bool, position_ms: u32) -> Result<(), Error> {
        if self.connect_state.current_track(MessageField::is_none) {
            debug!("current track is none, stopping playback");
            self.handle_stop();
            return Ok(());
        }

        let current_uri = self.connect_state.current_track(|t| &t.uri);
        let id = SpotifyUri::from_uri(current_uri)?;
        // Rustify: until the player says which request it is at, whatever it says is about the track
        // before. Several ends of that one in a row used to skip just as many tracks.
        self.play_request_id = None;
        // Rustify: to start a track over the player rewinds it, and ends the process if that fails.
        // Stopped first, it loads the track anew.
        if self.ended_uri.take().as_ref() == Some(current_uri) {
            self.player.stop();
        }
        self.player.load(id, start_playing, position_ms);

        self.connect_state
            .update_position(position_ms, self.now_ms());
        if start_playing {
            self.play_status = SpircPlayStatus::LoadingPlay { position_ms };
        } else {
            self.play_status = SpircPlayStatus::LoadingPause { position_ms };
        }
        self.connect_state.set_status(&self.play_status);

        Ok(())
    }

    async fn notify(&mut self) -> Result<(), Error> {
        self.connect_state.set_status(&self.play_status);

        if self.connect_state.is_playing() {
            self.connect_state
                .update_position_in_relation(self.now_ms());
        }

        self.connect_state.set_now(self.now_ms() as u64);

        self.tell_own();

        let answer = self.connect_state.send_state(&self.session).await?;
        // the answer is the shared state as it is now, with the other devices in it
        if let Ok(cluster) = <Cluster as protobuf::Message>::parse_from_bytes(&answer) {
            self.tell_cluster(&cluster);
            if self.connect_state.is_active() && self.active_from.is_none() {
                self.active_from = Some(cluster.server_timestamp_ms);
            }
        }
        Ok(())
    }

    fn set_volume(&mut self, volume: u16) {
        debug!("SpircTask::set_volume({volume})");

        let old_volume = self.connect_state.device_info().volume;
        let new_volume = volume as u32;
        if old_volume != new_volume || self.mixer.volume() != volume {
            self.update_volume = true;

            self.connect_state.set_volume(new_volume);
            self.mixer.set_volume(volume);
            if let Some(cache) = self.session.cache() {
                cache.save_volume(volume)
            }
            if self.connect_state.is_active() {
                self.player.emit_volume_changed_event(volume);
            }
        }
    }
}

impl Drop for SpircTask {
    fn drop(&mut self) {
        debug!("drop Spirc[{}]", self.spirc_id);
    }
}

/// Rustify: everything here runs without a network.
#[cfg(test)]
mod tests {
    use super::*;
    use crate::core::SessionConfig;
    use crate::playback::{
        audio_backend::{Sink, SinkResult},
        config::PlayerConfig,
        convert::Converter,
        decoder::AudioPacket,
        mixer::{MixerConfig, NoOpVolume, softmixer::SoftMixer},
    };
    use crate::protocol::{context_page::ContextPage, context_track::ContextTrack};

    const LIST: &str = "spotify:playlist:0000000000000000000000";

    struct Silence;
    impl Sink for Silence {
        fn write(&mut self, _: AudioPacket, _: &mut Converter) -> SinkResult<()> {
            Ok(())
        }
    }

    fn uri(n: usize) -> String {
        format!("spotify:track:{n:022}")
    }

    fn task() -> (SpircTask, mpsc::UnboundedReceiver<SpircNews>) {
        let session = Session::new(SessionConfig::default(), None);
        let player = Player::new(
            PlayerConfig::default(),
            session.clone(),
            Box::new(NoOpVolume),
            || Box::new(Silence),
        );
        // dropping the player would wait for the tracks it tries to load
        std::mem::forget(player.clone());
        let (observer, news) = mpsc::unbounded_channel();
        let dealer = session.dealer();
        let task = SpircTask {
            player,
            mixer: Arc::new(SoftMixer::open(MixerConfig::default()).unwrap()),
            connect_state: ConnectState::new(ConnectConfig::default(), &session),
            connect_established: true,
            play_request_id: None,
            play_status: SpircPlayStatus::Stopped,
            connection_id_update: dealer.listen_for("hm://a", |_| Ok(String::new())).unwrap(),
            connect_state_update: dealer.listen_for("hm://b", Message::from_raw).unwrap(),
            connect_state_volume_update: dealer.listen_for("hm://c", Message::from_raw).unwrap(),
            connect_state_logout_request: dealer.listen_for("hm://d", Message::from_raw).unwrap(),
            playlist_update: dealer.listen_for("hm://e", Message::from_raw).unwrap(),
            session_update: dealer.listen_for("hm://f", Message::try_from_json).unwrap(),
            connect_state_command: dealer.handle_for("hm://g").unwrap(),
            user_attributes_update: dealer.listen_for("hm://h", Message::from_raw).unwrap(),
            user_attributes_mutation: dealer.listen_for("hm://i", Message::from_raw).unwrap(),
            commands: None,
            player_events: None,
            context_resolver: ContextResolver::new(session.clone()),
            shutdown: false,
            session,
            transfer_state: None,
            update_volume: false,
            update_state: false,
            spirc_id: 0,
            observer: Some(observer),
            unavailable: 0,
            halted: None,
            active_from: None,
            ended_uri: None,
        };
        (task, news)
    }

    /// a task that has a list of this many tracks, as if Spotify had named them
    fn with_list(len: usize) -> (SpircTask, mpsc::UnboundedReceiver<SpircNews>) {
        let (mut task, news) = task();
        let tracks = (0..len)
            .map(|n| ContextTrack {
                uri: Some(uri(n)),
                uid: Some(format!("u{n}")),
                ..Default::default()
            })
            .collect();
        let list = Context {
            uri: Some(LIST.into()),
            pages: vec![ContextPage {
                tracks,
                ..Default::default()
            }],
            ..Default::default()
        };
        task.connect_state
            .update_context(list, ContextType::Default)
            .unwrap();
        (task, news)
    }

    fn command(json: serde_json::Value) -> Command {
        let mut json = json;
        json["logging_params"] = serde_json::json!({});
        serde_json::from_value(json).unwrap()
    }

    async fn run(task: &mut SpircTask, json: serde_json::Value) -> Result<(), Error> {
        task.handle_endpoint(command(json)).await
    }

    async fn play(task: &mut SpircTask, options: serde_json::Value) -> Result<(), Error> {
        run(
            task,
            serde_json::json!({
                "endpoint": "play", "context": { "uri": LIST }, "play_origin": {}, "options": options
            }),
        )
        .await
    }

    fn current(task: &SpircTask) -> String {
        task.connect_state.current_track(|t| t.uri.clone())
    }

    fn next(task: &SpircTask, count: usize) -> Vec<String> {
        let tracks = &task.connect_state.player().next_tracks;
        tracks.iter().take(count).map(|t| t.uri.clone()).collect()
    }

    fn unavailable(task: &mut SpircTask) {
        let track_id = SpotifyUri::from_uri(&current(task)).unwrap();
        task.play_request_id = Some(7);
        let event = PlayerEvent::Unavailable {
            play_request_id: 7,
            track_id,
        };
        task.handle_player_event(event).unwrap();
    }

    #[tokio::test]
    async fn starts_a_list_at_the_entry_named_by_its_uid() {
        let (mut task, _news) = with_list(5);
        let skip = serde_json::json!({ "skip_to": { "track_uid": "u3", "track_uri": uri(1) } });
        play(&mut task, skip).await.unwrap();
        assert!(task.connect_state.is_active());
        assert_eq!(current(&task), uri(3));
        assert_eq!(next(&task, 1), [uri(4)]);
        assert!(matches!(
            task.play_status,
            SpircPlayStatus::LoadingPlay { .. }
        ));
    }

    #[tokio::test]
    async fn starts_at_the_track_when_its_uid_is_not_known() {
        let (mut task, _news) = with_list(5);
        let skip = serde_json::json!({ "skip_to": { "track_uid": "other", "track_uri": uri(2), "track_index": 4 } });
        play(&mut task, skip).await.unwrap();
        assert_eq!(current(&task), uri(2));
    }

    #[tokio::test]
    async fn plays_a_track_the_list_does_not_have_and_the_list_after_it() {
        let (mut task, _news) = with_list(3);
        play(
            &mut task,
            serde_json::json!({ "skip_to": { "track_uri": uri(77) } }),
        )
        .await
        .unwrap();
        assert_eq!(current(&task), uri(77));
        assert_eq!(next(&task, 3), [uri(0), uri(1), uri(2)]);
    }

    #[tokio::test]
    async fn keeps_playing_when_another_list_cannot_be_had() {
        let (mut task, _news) = with_list(3);
        play(&mut task, serde_json::json!({})).await.unwrap();
        // nothing to ask without a network; the uri is one that is refused before asking
        let other = serde_json::json!({
            "endpoint": "play", "context": { "uri": "" }, "play_origin": {}, "options": {}
        });
        assert!(run(&mut task, other).await.is_err());
        assert_eq!(task.connect_state.context_uri(), LIST);
        assert_eq!(current(&task), uri(0));
        assert_eq!(next(&task, 1), [uri(1)]);
    }

    #[tokio::test]
    async fn skips_to_an_entry_and_keeps_what_the_user_queued() {
        let (mut task, _news) = with_list(6);
        play(&mut task, serde_json::json!({})).await.unwrap();
        let add = serde_json::json!({ "endpoint": "add_to_queue", "track": { "uri": uri(50) } });
        run(&mut task, add).await.unwrap();
        assert_eq!(next(&task, 2), [uri(50), uri(1)]);
        let skip =
            serde_json::json!({ "endpoint": "skip_next", "track": { "uri": uri(3), "uid": "u3" } });
        run(&mut task, skip).await.unwrap();
        assert_eq!(current(&task), uri(3));
        assert_eq!(next(&task, 2), [uri(50), uri(4)]);
        // and back again through what was passed over
        run(&mut task, serde_json::json!({ "endpoint": "skip_prev" }))
            .await
            .unwrap();
        assert_eq!(current(&task), uri(2));
    }

    #[tokio::test]
    async fn refuses_to_skip_to_an_unknown_track_even_when_the_list_repeats() {
        let (mut task, _news) = with_list(4);
        play(
            &mut task,
            serde_json::json!({ "player_options_override": { "repeating_context": true } }),
        )
        .await
        .unwrap();
        let skip = serde_json::json!({ "endpoint": "skip_next", "track": { "uri": uri(99) } });
        assert!(run(&mut task, skip).await.is_err());
        assert_eq!(current(&task), uri(0));
        assert_eq!(next(&task, 1), [uri(1)]);
    }

    #[tokio::test]
    async fn starts_the_first_track_over_instead_of_stopping() {
        let (mut task, _news) = with_list(3);
        play(&mut task, serde_json::json!({})).await.unwrap();
        run(&mut task, serde_json::json!({ "endpoint": "skip_prev" }))
            .await
            .unwrap();
        assert_eq!(current(&task), uri(0));
        assert!(matches!(
            task.play_status,
            SpircPlayStatus::LoadingPlay { .. }
        ));
    }

    #[tokio::test]
    async fn steps_over_tracks_that_are_gone_but_not_through_the_whole_list() {
        let (mut task, mut news) = with_list(60);
        play(&mut task, serde_json::json!({})).await.unwrap();
        unavailable(&mut task);
        unavailable(&mut task);
        assert_eq!(current(&task), uri(2));
        assert!(matches!(
            task.play_status,
            SpircPlayStatus::LoadingPlay { .. }
        ));
        for _ in 2..UNAVAILABLE_LIMIT {
            unavailable(&mut task);
        }
        assert_eq!(current(&task), uri(UNAVAILABLE_LIMIT - 1));
        assert!(matches!(task.play_status, SpircPlayStatus::Stopped));
        let mut halts = Vec::new();
        while let Ok(heard) = news.try_recv() {
            if let SpircNews::Halted(halt) = heard {
                halts.push(halt)
            }
        }
        assert_eq!(halts, [Some(Halt::Unavailable)]);
        // trying again starts with the track it stopped at, and hears when that works
        run(&mut task, serde_json::json!({ "endpoint": "resume" }))
            .await
            .unwrap();
        task.play_request_id = Some(8);
        let playing = PlayerEvent::Playing {
            play_request_id: 8,
            track_id: SpotifyUri::from_uri(&current(&task)).unwrap(),
            position_ms: 0,
        };
        task.handle_player_event(playing).unwrap();
        assert!(matches!(news.try_recv(), Ok(SpircNews::Halted(None))));
    }

    #[test]
    fn stops_sooner_when_keys_are_refused() {
        assert_eq!(reason_to_halt(1, 1), None);
        assert_eq!(reason_to_halt(2, 1), None);
        assert_eq!(reason_to_halt(2, 2), Some(Halt::Refused));
        assert_eq!(reason_to_halt(0, 2), None);
        assert_eq!(
            reason_to_halt(0, UNAVAILABLE_LIMIT),
            Some(Halt::Unavailable)
        );
    }

    #[tokio::test]
    async fn several_ends_of_one_track_move_on_once() {
        let (mut task, _news) = with_list(5);
        play(&mut task, serde_json::json!({})).await.unwrap();
        task.play_request_id = Some(3);
        for _ in 0..3 {
            let end = PlayerEvent::EndOfTrack {
                play_request_id: 3,
                track_id: SpotifyUri::from_uri(&uri(0)).unwrap(),
            };
            task.handle_player_event(end).unwrap();
        }
        assert_eq!(current(&task), uri(1));
    }

    #[tokio::test]
    async fn repeats_the_list_while_a_queued_track_plays() {
        let (mut task, _news) = with_list(4);
        play(
            &mut task,
            serde_json::json!({ "skip_to": { "track_uid": "u1" } }),
        )
        .await
        .unwrap();
        let add = serde_json::json!({ "endpoint": "add_to_queue", "track": { "uri": uri(50) } });
        run(&mut task, add).await.unwrap();
        run(&mut task, serde_json::json!({ "endpoint": "skip_next" }))
            .await
            .unwrap();
        assert_eq!(current(&task), uri(50));
        run(
            &mut task,
            serde_json::json!({ "endpoint": "set_options", "repeating_context": true }),
        )
        .await
        .unwrap();
        assert_eq!(current(&task), uri(50));
        let after = next(&task, 4);
        assert_eq!(after, [uri(2), uri(3), "spotify:delimiter".into(), uri(0)]);
        for on in [true, false] {
            let shuffle = serde_json::json!({ "endpoint": "set_shuffling_context", "value": on });
            run(&mut task, shuffle).await.unwrap();
            assert_eq!(current(&task), uri(50));
        }
    }

    #[tokio::test]
    async fn plays_a_rearranged_queue_in_its_new_order() {
        let (mut task, _news) = with_list(6);
        play(&mut task, serde_json::json!({})).await.unwrap();
        let entry = |n: usize, provider: &str| serde_json::json!({ "uri": uri(n), "uid": format!("u{n}"), "provider": provider });
        let order = serde_json::json!({
            "endpoint": "set_queue",
            "next_tracks": [entry(4, "queue"), entry(1, "context"), entry(2, "context"), entry(3, "context"), entry(5, "context")],
            "prev_tracks": [], "queue_revision": ""
        });
        run(&mut task, order).await.unwrap();
        let mut heard = Vec::new();
        for _ in 0..5 {
            run(&mut task, serde_json::json!({ "endpoint": "skip_next" }))
                .await
                .unwrap();
            heard.push(current(&task));
        }
        assert_eq!(heard, [uri(4), uri(1), uri(2), uri(3), uri(5)]);
    }

    #[tokio::test]
    async fn stays_active_when_an_older_state_still_names_another_device() {
        let (mut task, _news) = with_list(3);
        play(&mut task, serde_json::json!({})).await.unwrap();
        let state = |at| {
            let cluster = Cluster {
                active_device_id: "phone".into(),
                server_timestamp_ms: at,
                ..Default::default()
            };
            ClusterUpdate {
                cluster: MessageField::some(cluster),
                ..Default::default()
            }
        };
        task.handle_cluster_update(state(100)).await.unwrap();
        assert!(task.connect_state.is_active());
        task.active_from = Some(200);
        task.handle_cluster_update(state(199)).await.unwrap();
        assert!(task.connect_state.is_active());
    }

    #[tokio::test]
    async fn refuses_commands_for_another_device_and_still_sets_the_volume() {
        let (mut task, mut news) = with_list(3);
        let (done, outcome) = oneshot::channel();
        let pause = command(serde_json::json!({ "endpoint": "pause" }));
        task.handle_command(SpircCommand::Run(Box::new(pause), done))
            .await
            .unwrap();
        assert!(outcome.await.unwrap().is_err());
        task.handle_command(SpircCommand::SetVolume(12345))
            .await
            .unwrap();
        let mut volume = None;
        while let Ok(SpircNews::Own { device, .. }) = news.try_recv() {
            volume = Some(device.volume)
        }
        assert_eq!(volume, Some(12345));
    }

    #[tokio::test]
    async fn a_silenced_device_stops_and_is_none_to_play_on() {
        let (mut task, _news) = with_list(3);
        task.connect_state.set_active(true);
        assert!(task.connect_state.device_info().can_play);
        // there is nobody to tell, and it holds all the same
        task.handle_command(SpircCommand::Silence).await.ok();
        assert!(!task.connect_state.is_active());
        let device = task.connect_state.device_info();
        assert!(!device.can_play && device.capabilities.hidden);
        assert!(!device.capabilities.can_be_player && !device.capabilities.is_controllable);
    }

    #[tokio::test]
    async fn asks_again_for_a_list_that_failed_when_the_user_wants_it() {
        let session = Session::new(SessionConfig::default(), None);
        let mut resolver = ContextResolver::new(session);
        let list =
            || ResolveContext::from_uri(LIST, LIST, ContextType::Default, ContextAction::Replace);
        resolver.add(list());
        resolver.mark_next_unavailable();
        resolver.clear();
        resolver.add(list());
        assert!(!resolver.has_next());
        resolver.add_again(list());
        assert!(resolver.has_next());
    }
}
