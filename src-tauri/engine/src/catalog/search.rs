//! Search. GraphQL finds everything; the service the player uses finds tracks only, and is there for when
//! GraphQL does not work.

use super::{
    ask::{Fail, NO_ANSWER},
    ids, map, Account, Catalog, Result,
};
use crate::protocol::SearchResults;
use serde_json::{json, Value};

/// How many hits are asked for, of everything together and of tracks.
const HITS: usize = 50;

impl Catalog {
    pub async fn search(&self, query: &str) -> Result<SearchResults> {
        let query = query.trim();
        if query.is_empty() {
            return Ok(SearchResults::default());
        }
        let account = self.account();
        let mut ways = self.ask.ways("search");
        if let Some(results) = ways.took("graphql", self.search_by_gql(query).await) {
            return Ok(results);
        }
        if let Some(results) = ways.took("context", self.search_by_context(&account, query).await) {
            return Ok(results);
        }
        Err(ways.none(NO_ANSWER))
    }

    async fn search_by_gql(&self, query: &str) -> std::result::Result<SearchResults, Fail> {
        let common = json!({
            "offset": 0, "limit": HITS, "numberOfTopResults": HITS, "includeAudiobooks": false, "includeAuthors": false,
            "includePreReleases": false, "includeAlbumPreReleases": false, "includeEpisodeContentRatingsV2": false,
            "includeArtistHasConcertsField": false, "includeLocalConcertsField": false
        });
        let with = |more: Value| {
            let mut all = common.clone();
            if let (Some(all), Value::Object(more)) = (all.as_object_mut(), more) {
                all.extend(more);
            }
            all
        };
        let (top, tracks) = tokio::join!(
            self.gql.query("searchTopResultsList", with(json!({ "query": query, "sectionFilters": ["GENERIC"] }))),
            self.gql.query("searchTracks", with(json!({ "searchTerm": query })))
        );
        let found = |answer: &Value| answer["searchV2"].is_object();
        let why = match (&top, &tracks) {
            (Err(why), Err(_)) => Some(why.clone()),
            _ => None,
        };
        // Either of the two will do; together they find more.
        let (top, tracks) = (top.unwrap_or_default(), tracks.unwrap_or_default());
        if found(&top) || found(&tracks) {
            Ok(map::search_from_gql(&top, &tracks))
        } else {
            Err(why.unwrap_or(Fail::Unreadable("no search")))
        }
    }

    async fn search_by_context(&self, account: &Account, query: &str) -> std::result::Result<SearchResults, Fail> {
        let words: Vec<_> = query.split_whitespace().map(ids::encode).collect();
        let mut uris = self.context_tracks(&format!("spotify:search:{}", words.join("+"))).await?;
        uris.truncate(HITS);
        let mut details = self.details(account, &uris).await?;
        Ok(SearchResults { tracks: uris.iter().filter_map(|uri| details.remove(uri)).collect(), ..Default::default() })
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{
        catalog::{
            gql::fake::{knows_operations, operation},
            metadata::fake::knows_tracks,
            testing::{catalog, gql_track, track},
        },
        web::testing::{url, FakeWeb},
    };

    fn knows_hits(web: &FakeWeb) {
        operation(web, "searchTopResultsList", |variables| {
            assert_eq!(variables["query"], "never gonna");
            json!({ "searchV2": { "topResultsV2": { "itemsV2": [{ "item": { "data": gql_track(&track(1)) } }, { "item": { "data": { "uri": "spotify:album:b", "name": "Alb" } } }] } } })
        });
    }

    fn uris(results: &SearchResults) -> Vec<&str> {
        results.tracks.iter().map(|track| track.uri.as_str()).collect()
    }

    #[tokio::test]
    async fn finds_with_graphql() {
        let web = FakeWeb::new();
        knows_operations(&web);
        knows_hits(&web);
        operation(&web, "searchTracks", |variables| {
            assert_eq!((&variables["searchTerm"], &variables["offset"]), (&json!("never gonna"), &json!(0)));
            json!({ "searchV2": { "tracksV2": { "items": [{ "item": { "data": gql_track(&track(1)) } }, { "item": { "data": gql_track(&track(2)) } }] } } })
        });
        let results = catalog(&web).search("  never gonna ").await.unwrap();
        assert_eq!(uris(&results), [track(1), track(2)]);
        assert_eq!(results.albums.len(), 1);
    }

    #[tokio::test]
    async fn half_an_answer_is_better_than_none() {
        let web = FakeWeb::new();
        knows_operations(&web);
        knows_hits(&web);
        assert_eq!(uris(&catalog(&web).search("never gonna").await.unwrap()), [track(1)]);
    }

    #[tokio::test]
    async fn finds_tracks_without_graphql() {
        let web = FakeWeb::new();
        let tracks: Vec<_> = [2, 1, 3].map(|n| json!({ "uri": format!("{}?q=never", track(n)) })).into();
        web.json("/context-resolve/v1/spotify:search:never+gonna+g%2Fx", json!({ "pages": [{ "tracks": tracks }] }));
        knows_tracks(&web, &[track(3)]);
        let results = catalog(&web).search("never  gonna g/x").await.unwrap();
        assert_eq!(uris(&results), [track(2), track(1)]);
        assert!(results.artists.is_empty());
    }

    #[tokio::test]
    async fn says_so_if_nothing_works_and_asks_nothing_for_nothing() {
        let web = FakeWeb::new();
        assert_eq!(catalog(&web).search(" ").await, Ok(SearchResults::default()));
        assert!(web.asked.lock().unwrap().is_empty());
        assert_eq!(catalog(&web).search("x").await, Err(NO_ANSWER.into()));
        assert!(web.asked.lock().unwrap().iter().all(|ask| !url(ask).contains("api.spotify.com")));
    }
}
