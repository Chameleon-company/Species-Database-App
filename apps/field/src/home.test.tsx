import type { Species } from "@sda/shared/species";
import { renderToString } from "preact-render-to-string";
import { describe, expect, it } from "vitest";
import { HomeView, type State } from "./home.tsx";

const species = { common_name: "Ai Kameli", scientific_name: "Santalum album" } as Species;
const page = (state: State) => renderToString(<HomeView state={state} />);

describe("HomeView", () => {
  it("shows the species that loaded", () => {
    const html = page({ status: "ready", species });
    expect(html).toMatch(/<h1[^>]*>Ai Kameli</);
    expect(html).toContain("<i>Santalum album</i>");
  });

  it("says that the list is empty", () => {
    expect(page({ status: "ready", species: undefined })).toContain("No species found.");
  });

  it("announces a failed load with its reason", () => {
    const html = page({ status: "error", message: "offline" });
    expect(html).toMatch(/<p role="alert"[^>]*>Could not load species. offline</);
  });
});
