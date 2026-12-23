// A send that was handed to the node and got no answer: the notice about
// it, in the same words on Home and on Send. Until the node has been asked
// since, it may have gone out. Once the node says it does not have it, the
// notice says that, with when, and offers the way on.

import { Button, Group } from '@mantine/core';
import type { ReactNode } from 'react';

import { ABSENT_NEXT, ABSENT_TITLE, UNANSWERED_NEXT, UNANSWERED_TITLE } from '../app/words';
import { whenInSentence } from '../util/time';
import { Caution } from './Notice';

export function UnansweredSend({
  what,
  checkedAt,
  onClose,
  onGiveUp,
  children,
}: {
  /** The amount and who it is to ("0.5 NPT to Bob"), as the screen writes them. */
  what: ReactNode;
  /** When the node, asked since, did not have the send; null while that is not known. */
  checkedAt: number | null;
  onClose: () => void;
  /** Where giving up can be done from here, its button is offered once the node does not have the send. */
  onGiveUp?: () => void;
  children?: ReactNode;
}) {
  // One sentence in one element: a notice stacks what it holds as lines.
  return checkedAt === null ? (
    <Caution title={UNANSWERED_TITLE} onClose={onClose} closeLabel="Dismiss">
      <span>
        No answer came back from the node for your {what}. {UNANSWERED_NEXT}
      </span>
      {children}
    </Caution>
  ) : (
    <Caution title={ABSENT_TITLE} onClose={onClose} closeLabel="Dismiss">
      <span>
        No answer came back for your {what}, and the node does not have it (checked {whenInSentence(checkedAt)}). {ABSENT_NEXT}
      </span>
      {onGiveUp && (
        <Group mt={4}>
          <Button variant="light" size="compact-sm" className="vault-tap" onClick={onGiveUp}>
            Give up on this send
          </Button>
        </Group>
      )}
      {children}
    </Caution>
  );
}
