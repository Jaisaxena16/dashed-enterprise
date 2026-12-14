// A short message Dashed keeps in front of you until you dismiss it, for example that it restored your tasks from the last
// good copy. Notices come from the server (they survive a restart), so a closed browser tab does not lose them.
import { X } from 'lucide-react';
import { ROUTES } from '../../../shared/api.ts';
import { api, path } from '../api.ts';
import { errorText } from '../hooks.ts';
import { useDashed } from '../store.ts';
import { IconButton } from '../ui/kit.tsx';
import { useWelcomeOpen } from '../welcome/welcomeOpen.ts';

export default function NoticeBanner() {
  const notices = useDashed((s) => s.notices);
  // The first-run welcome covers the page and stands it down, so a notice under it could be neither seen nor closed.
  // It waits and shows the moment the welcome is done.
  const welcomeOpen = useWelcomeOpen();
  if (!notices.length || welcomeOpen) return null;
  const dismiss = async (id: string) => {
    // Gone at once; the server's event confirms it.
    useDashed.setState({ notices: useDashed.getState().notices.filter((n) => n.id !== id) });
    try {
      await api.post(path(ROUTES.noticeDismiss, { id }));
    } catch (err) {
      useDashed.getState().toast('error', errorText(err));
    }
  };
  return (
    <div className="notice-stack" role="region" aria-label="Notices from Dashed" data-notice-stack>
      {notices.map((n) => (
        <div key={n.id} className="notice" role="status" data-notice={n.kind}>
          <p className="notice__text">{n.text}</p>
          <IconButton icon={X} label="Dismiss this notice" size="sm" onClick={() => void dismiss(n.id)} />
        </div>
      ))}
    </div>
  );
}
