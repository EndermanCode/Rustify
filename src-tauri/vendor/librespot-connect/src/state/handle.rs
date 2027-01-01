use crate::{
    core::{Error, dealer::protocol::SetQueueCommand},
    state::{
        ConnectState,
        context::{ContextType, ResetContext},
        metadata::Metadata,
        provider::IsProvider,
    },
};
use librespot_protocol::player::ProvidedTrack;
use protobuf::MessageField;

impl ConnectState {
    pub fn handle_shuffle(&mut self, shuffle: bool) -> Result<(), Error> {
        // Rustify: checked first, a refused change must not show as made
        if shuffle {
            self.validate_shuffle_allowed()?;
        }
        self.set_shuffle(shuffle);

        if shuffle {
            return self.shuffle_new();
        }

        self.reset_context(ResetContext::DefaultIndex);

        if self.current_track(MessageField::is_none) {
            return Ok(());
        }

        match self.current_track(|t| t.get_context_index()) {
            Some(current_index) => self.reset_playback_to_position(Some(current_index)),
            None => self.go_on_from_current(),
        }
    }

    pub fn handle_set_queue(&mut self, set_queue: SetQueueCommand) {
        self.set_next_tracks(set_queue.next_tracks);
        self.set_prev_tracks(set_queue.prev_tracks);
        self.update_queue_revision();
    }

    pub fn handle_set_repeat_context(&mut self, repeat: bool) -> Result<(), Error> {
        self.set_repeat_context(repeat);

        if repeat {
            if let ContextType::Autoplay = self.fill_up_context {
                self.fill_up_context = ContextType::Default;
            }
        }

        // Rustify: similar tracks are playing, and the list they came after is not repeated
        if self.active_context != ContextType::Default {
            return Ok(());
        }
        self.go_on_from_current()
    }

    /// Rustify: sets up what comes before and after the current track. It was looked for in the list by
    /// its uri alone, which found the wrong one of two entries of the same track, and failed for a
    /// track from the queue; that one is where the last track of the list was.
    fn go_on_from_current(&mut self) -> Result<(), Error> {
        let ctx = self.get_context(ContextType::Default)?;
        let index = |same: &dyn Fn(&ProvidedTrack, &ProvidedTrack) -> bool| {
            ConnectState::find_index_in_context(ctx, |c| self.current_track(|t| same(c, t))).ok()
        };
        let index = index(&|c, t| c.uid == t.uid)
            .or_else(|| index(&|c, t| c.uri == t.uri))
            .or_else(|| self.find_first_prev_track_index(ctx));

        if index.is_none() && !self.current_track(|t| t.is_queue()) {
            // the list does not know this track; it must not be swapped for the first one
            self.clear_next_tracks();
            return self.fill_up_next_tracks();
        }
        self.reset_playback_to_position(index)
    }
}
