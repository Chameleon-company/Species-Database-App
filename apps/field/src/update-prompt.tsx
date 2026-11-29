import { Bilingual } from "./bilingual.tsx";
import { button, primaryButton, prompt, promptActions, text } from "./styles.ts";

export interface UpdatePromptProps {
  onUpdate: () => void;
  onClose: () => void;
}

export function UpdatePrompt({ onUpdate, onClose }: UpdatePromptProps) {
  return (
    <div style={prompt}>
      <p style={text}>
        <Bilingual message="updateReady" />
      </p>
      <div style={promptActions}>
        <button type="button" style={primaryButton} onClick={onUpdate}>
          <Bilingual message="update" />
        </button>
        <button type="button" style={button} onClick={onClose}>
          <Bilingual message="close" />
        </button>
      </div>
    </div>
  );
}
