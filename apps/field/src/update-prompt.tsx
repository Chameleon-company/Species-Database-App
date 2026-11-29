import { Bilingual } from "./bilingual.tsx";

const button = "min-h-12 rounded-lg border border-primary p-2 leading-tight";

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
    <div class="fixed inset-x-4 bottom-[calc(1rem+env(safe-area-inset-bottom))] z-10 mx-auto max-w-lg rounded-xl border border-border bg-card p-4 shadow-prompt">
      <p>
        <Bilingual message="updateReady" />
      </p>
      <div class="mt-3 grid grid-cols-2 gap-2">
        <button
          type="button"
          class={`${button} ${pending ? "text-primary" : "bg-primary text-primary-foreground"}`}
          aria-disabled={pending}
          onClick={pending ? undefined : onUpdate}
        >
          <Bilingual message={pending ? "loading" : "update"} />
        </button>
        <button
          type="button"
          class={`${button} text-primary ${pending ? "opacity-60" : ""}`}
          aria-disabled={pending}
          onClick={pending ? undefined : onClose}
        >
          <Bilingual message="close" />
        </button>
      </div>
    </div>
  );
}
