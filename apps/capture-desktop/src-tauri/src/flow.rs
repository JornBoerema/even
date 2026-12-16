//! One capture can be in flight, independent of how many finished editors are open.
//! Never hold the flow lock across an OS call, image processing or window creation.

#[derive(Default)]
pub enum Flow {
    #[default]
    Idle,
    Working(String),
    Selecting {
        id: String,
        overlays: Vec<String>,
        ready: Vec<String>,
    },
}

impl Flow {
    /// A visible selection can be replaced. Repeated shortcuts while the screen
    /// is being frozen or an editor is still loading must not queue more work.
    pub fn begin(&mut self) -> Option<String> {
        match self {
            Self::Idle => {}
            Self::Selecting {
                overlays, ready, ..
            } if ready.len() == overlays.len() => {}
            _ => return None,
        }
        let id = uuid::Uuid::new_v4().simple().to_string();
        *self = Self::Working(id.clone());
        Some(id)
    }

    pub fn working(&self, ticket: &str) -> bool {
        matches!(self, Self::Working(id) if id == ticket)
    }

    /// The deadline covers native work and hidden webviews only. The user
    /// can take as long as they want to select a region once it is visible.
    pub fn expire(&mut self, ticket: &str) -> bool {
        let loading = matches!(self, Self::Selecting { id, overlays, ready }
            if id == ticket && ready.len() < overlays.len());
        if loading || self.working(ticket) {
            *self = Self::Idle;
            return true;
        }
        false
    }

    pub fn finish(&mut self, ticket: &str) -> bool {
        if !self.working(ticket) {
            return false;
        }
        *self = Self::Idle;
        true
    }

    pub fn select(&mut self, ticket: &str, overlays: Vec<String>) -> bool {
        if !self.working(ticket) || overlays.is_empty() {
            return false;
        }
        *self = Self::Selecting {
            id: ticket.to_owned(),
            overlays,
            ready: Vec::new(),
        };
        true
    }

    /// Present the group together, so a slow secondary display cannot steal
    /// focus or appear over the editor after the user has already selected.
    pub fn ready(&mut self, overlay: &str) -> Option<Vec<String>> {
        let Self::Selecting {
            overlays, ready, ..
        } = self
        else {
            return None;
        };
        if !overlays.iter().any(|id| id == overlay) || ready.iter().any(|id| id == overlay) {
            return None;
        }
        ready.push(overlay.to_owned());
        (ready.len() == overlays.len()).then(|| overlays.clone())
    }

    pub fn contains(&self, overlay: &str) -> bool {
        matches!(self, Self::Selecting { overlays, .. } if overlays.iter().any(|id| id == overlay))
    }

    pub fn cancel(&mut self, overlay: &str) -> bool {
        if !self.contains(overlay) {
            return false;
        }
        *self = Self::Idle;
        true
    }

    /// The first monitor to submit wins. All later events, including Esc and
    /// destruction callbacks from the other monitors, belong to the old selection.
    pub fn submit(&mut self, overlay: &str) -> Option<String> {
        if !self.contains(overlay) {
            return None;
        }
        self.begin()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn repeats_cannot_queue_editors_and_ready_allows_a_new_capture() {
        let mut flow = Flow::default();

        let first = flow.begin().unwrap();
        for _ in 1..1000 {
            assert!(flow.begin().is_none());
        }
        assert!(flow.finish(&first));
        let next = flow.begin().unwrap();
        assert!(!flow.finish(&first));
        assert!(flow.working(&next));
    }

    #[test]
    fn late_results_after_a_stall_are_ignored() {
        let mut flow = Flow::default();

        let stalled = flow.begin().unwrap();
        assert!(flow.expire(&stalled));
        let retry = flow.begin().unwrap();
        assert!(!flow.expire(&stalled));
        assert!(!flow.select(&stalled, vec!["old".into()]));
        assert!(!flow.finish(&stalled));
        assert!(flow.finish(&retry));
    }

    #[test]
    fn stalled_hidden_windows_expire_and_do_not_appear_late() {
        let mut flow = Flow::default();
        let ticket = flow.begin().unwrap();
        flow.select(&ticket, vec!["left".into(), "right".into()]);
        assert!(flow.ready("left").is_none());
        assert!(flow.begin().is_none());
        assert!(flow.expire(&ticket));
        assert!(flow.ready("right").is_none());
        assert!(flow.begin().is_some());
    }

    #[test]
    fn only_one_monitor_can_submit_and_stale_windows_cannot_cancel() {
        let mut flow = Flow::default();
        let first = flow.begin().unwrap();
        assert!(flow.select(&first, vec!["left".into(), "right".into()]));
        assert!(flow.ready("left").is_none());
        assert!(flow.ready("left").is_none());
        assert!(flow.ready("stale").is_none());
        assert_eq!(flow.ready("right").unwrap(), ["left", "right"]);
        let crop = flow.submit("right").unwrap();
        assert!(flow.ready("left").is_none());
        assert!(flow.submit("right").is_none());
        assert!(flow.submit("left").is_none());
        assert!(!flow.cancel("left"));
        assert!(flow.finish(&crop));
    }

    #[test]
    fn replacing_and_cancelling_selections_is_scoped_to_the_current_group() {
        let mut flow = Flow::default();
        let first = flow.begin().unwrap();
        assert!(flow.select(&first, vec!["old".into()]));
        assert!(flow.ready("old").is_some());
        assert!(!flow.expire(&first));
        let second = flow.begin().unwrap();
        assert!(flow.select(&second, vec!["new".into()]));
        assert!(!flow.cancel("old"));
        assert!(flow.submit("old").is_none());
        assert!(flow.cancel("new"));
        assert!(flow.begin().is_some());
    }
}
