import { Link } from "wouter-preact";
import { Bilingual } from "./bilingual.tsx";

export function NotFound() {
  return (
    <>
      <h1 class="text-2xl/tight font-bold">
        <Bilingual message="noResultsFound" />
      </h1>
      <Link href="/" class="inline-block py-3 text-primary underline">
        <Bilingual message="home" />
      </Link>
    </>
  );
}
