import { locales, translate, type MessageKey } from "@sda/i18n/translate";

function Bilingual({ message }: { message: MessageKey }) {
  return (
    <>
      {locales.map((locale) => (
        <span key={locale} lang={locale}>
          {translate(locale, message)}
        </span>
      ))}
    </>
  );
}

export interface UpdatePromptProps {
  onUpdate: () => void;
  onClose: () => void;
}

export function UpdatePrompt({ onUpdate, onClose }: UpdatePromptProps) {
  return (
    <div class="update-prompt">
      <p>
        <Bilingual message="updateReady" />
      </p>
      <div class="update-prompt-actions">
        <button type="button" class="primary" onClick={onUpdate}>
          <Bilingual message="update" />
        </button>
        <button type="button" onClick={onClose}>
          <Bilingual message="close" />
        </button>
      </div>
    </div>
  );
}
