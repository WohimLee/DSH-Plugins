import type { ReactNode } from 'react';
import type { ComposerBarOwnerProps, ComposerChainProps, ConversationViewsProps } from '@deepseek-ai/dsh-client-ui-conversation/client';
import type { StoredEntry } from '@deepseek-ai/dsh-client-ui-slots';

/**
 * A composition-only prototype. No registration, DOM lookup or native-module import.
 * The caller must obtain renderBar from the content Factory's authorized renderSlot
 * (for example its declared local `views` component); a chain entry cannot mint it.
 */
export interface QuestionCoexistProps {
  question: ReactNode;
  bar: ComposerBarOwnerProps;
  renderBar: (owner: ComposerBarOwnerProps) => ReactNode;
}

export function QuestionCoexist({ question, bar, renderBar }: QuestionCoexistProps): ReactNode {
  return <div data-workbench-question-coexist="" style={{ display: 'grid', gap: 8, minWidth: 0 }}>
    {question}
    {renderBar(bar)}
  </div>;
}

/** The documented local Factory position carries the original render authorization. */
export function authorizedComposerBar(props: Pick<ConversationViewsProps, 'renderSlot'>): QuestionCoexistProps['renderBar'] {
  return owner => props.renderSlot('conversation.composer.bar', owner);
}

/**
 * Ask the original selector to narrow its own carrier, rather than forging an
 * instanceof brand or treating a Session status summary as an answer channel.
 * This does not call component/inject/store or mutate a StoredEntry.
 */
export function matchOrdinaryQuestion(entry: Pick<StoredEntry, 'select'>, owner: ComposerChainProps): unknown | null {
  if (owner.pendingInteraction?.kind !== 'question' || entry.select === undefined) return null;
  const matched = (entry.select as (value: ComposerChainProps) => unknown)(owner);
  return matched === null || matched === undefined ? null : matched;
}
