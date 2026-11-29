import { Bilingual } from "./bilingual.tsx";
import { button, pendingButton, primaryButton, prompt, promptActions, text } from "./styles.ts";

export interface UpdatePromptProps {
  pending: boolean;
  onUpdate: () => void;
  onClose: () => void;
}

/** While `pending`, both buttons keep focus and are `aria-disabled`, and a tap does nothing. The Update
 * button loses its fill and keeps full contrast for its label. */
export function UpdatePrompt({ pending, onUpdate, onClose }: UpdatePromptProps) {
  return (
    <div style={prompt}>
      <p style={text}>
        <Bilingual message="updateReady" />
      </p>
      <div style={promptActions}>
        <button
          type="button"
          style={pending ? button : primaryButton}
          aria-disabled={pending}
          onClick={pending ? undefined : onUpdate}
        >
          <Bilingual message={pending ? "loading" : "update"} />
        </button>
        <button
          type="button"
          style={pending ? pendingButton : button}
          aria-disabled={pending}
          onClick={pending ? undefined : onClose}
        >
          <Bilingual message="close" />
        </button>
      </div>
    </div>
  );
}
