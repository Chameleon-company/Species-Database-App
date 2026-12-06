import { TOKEN_KEY } from "../shared/api/adminSession";

/** Runs in the page before the first paint. Without a token it adds the class that hides the skeleton. */
export const sessionScript = `if (!localStorage.getItem(${JSON.stringify(TOKEN_KEY)})?.trim()) document.documentElement.classList.add("signed-out");`;
