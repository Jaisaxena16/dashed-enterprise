// The question a person is asked when a start would go over a spending, plan or quiet-hours limit:
// "This goes over your daily limit of $25. Start anyway?" Mounted once in the app. api.ts calls ask() when the server answers 409
// "over-limit"; the answer decides whether the same request is sent again with startAnyway.
import { useEffect, useState } from 'react';
import { ShieldAlert } from 'lucide-react';
import { setStartAnywayAsker } from '../api.ts';
import { Button, Modal } from './kit.tsx';

interface Pending {
  question: string;
  resolve: (yes: boolean) => void;
}

export function StartAnywayHost() {
  const [pending, setPending] = useState<Pending | undefined>();

  useEffect(() => {
    setStartAnywayAsker(
      (question) =>
        new Promise<boolean>((resolve) => {
          // A second question while one is open is a "no" for the older one, so nothing waits forever.
          setPending((old) => {
            old?.resolve(false);
            return { question, resolve };
          });
        }),
    );
    return () => setStartAnywayAsker(undefined);
  }, []);

  const answer = (yes: boolean) => {
    setPending((p) => {
      p?.resolve(yes);
      return undefined;
    });
  };

  // "This goes over your daily limit of $25. Start anyway?" is split so the question is a heading and the sentence is the body.
  const [lead, ask] = splitQuestion(pending?.question ?? '');
  return (
    <Modal open={!!pending} onClose={() => answer(false)} label="Over a limit" title="This is over a limit">
      <div className="vw-mbody sa-body">
        <ShieldAlert className="sa-icon" aria-hidden />
        <div>
          <p className="sa-lead">{lead}</p>
          <p className="sa-ask">{ask}</p>
        </div>
      </div>
      <div className="vw-mfoot pair-dialog__foot">
        <Button variant="quiet" onClick={() => answer(false)} autoFocus>
          Cancel
        </Button>
        <Button variant="primary" onClick={() => answer(true)}>
          Start anyway
        </Button>
      </div>
    </Modal>
  );
}

/** The server's sentence ends with "Start anyway?": that part is the question. */
export function splitQuestion(text: string): [string, string] {
  const m = /^(.*?)\s*(Start anyway\?)$/s.exec(text.trim());
  return m ? [m[1], m[2]] : [text, 'Start anyway?'];
}
