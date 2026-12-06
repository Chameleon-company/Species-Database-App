/** The path in an old hash link, such as `/species/5` in `/#/species/5`. A hash that could name another host has none. */
export const hashPath = (hash: string) => hash.match(/^#?(\/(?![/\\]).*)/)?.[1];

type HashWindow = { location: Pick<Location, "hash">; history: Pick<History, "replaceState"> };

/** Replaces an old hash link by its path, so that the first match sees the path. */
export function openHashPath({ location, history }: HashWindow) {
  const path = hashPath(location.hash);
  if (path) history.replaceState(null, "", path);
}
