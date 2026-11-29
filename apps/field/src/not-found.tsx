import { Link } from "wouter-preact";
import { Bilingual } from "./bilingual.tsx";
import { heading, link } from "./styles.ts";

export function NotFound() {
  return (
    <>
      <h1 style={heading}>
        <Bilingual message="noResultsFound" />
      </h1>
      <Link href="/" style={link}>
        <Bilingual message="home" />
      </Link>
    </>
  );
}
