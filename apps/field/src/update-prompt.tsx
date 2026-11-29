import { Bilingual } from "./bilingual.tsx";
import { button, dimmedButton, primaryButton, prompt, promptActions, text } from "./styles.ts";

export interface UpdatePromptProps {
  pending: boolean;
  onUpdate: () => void;
  onClose: () => void;
}

/**
 * While `pending`, both buttons keep focus, are `aria-disabled` and ignore a tap.
 * Update loses its fill, and its label keeps full contrast.
 */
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
          style={pending ? dimmedButton : button}
          aria-disabled={pending}
          onClick={pending ? undefined : onClose}
        >
          <Bilingual message="close" />
        </button>
      </div>
    </div>
  );
}
