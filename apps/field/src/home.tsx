import { useEffect, useState } from "preact/hooks";
import type { Species } from "@sda/shared/species";
import { fetchBundle, firstSpecies } from "./bundle.ts";
import { heading, text } from "./styles.ts";

export type State =
  | { status: "loading" }
  | { status: "error"; message: string }
  | { status: "ready"; species: Species | undefined };

export function Home() {
  const [state, setState] = useState<State>({ status: "loading" });

  useEffect(() => {
    const controller = new AbortController();
    fetchBundle(import.meta.env.VITE_API_BASE, { signal: controller.signal })
      .then((bundle) => setState({ status: "ready", species: firstSpecies(bundle) }))
      .catch((error: unknown) => {
        if (controller.signal.aborted) return;
        setState({
          status: "error",
          message: error instanceof Error ? error.message : "Unknown error",
        });
      });
    return () => controller.abort();
  }, []);

  return <HomeView state={state} />;
}

export function HomeView({ state }: { state: State }) {
  if (state.status === "loading") return <p style={text}>Loading species…</p>;
  if (state.status === "error")
    return (
      <p role="alert" style={text}>
        Could not load species. {state.message}
      </p>
    );
  if (!state.species) return <p style={text}>No species found.</p>;
  return (
    <article>
      <h1 style={heading}>{state.species.common_name}</h1>
      <p style={text}>
        <i>{state.species.scientific_name}</i>
      </p>
    </article>
  );
}
