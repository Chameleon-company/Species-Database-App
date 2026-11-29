/** The path in an old hash link, such as `/species/5` in `/#/species/5`. A hash that could name another host has none. */
export const hashPath = (hash: string) => hash.match(/^#?(\/(?![/\\]).*)/)?.[1];
