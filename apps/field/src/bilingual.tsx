import { locales, translate, type MessageKey } from "@sda/i18n/translate";
import { block } from "./styles.ts";

export function Bilingual({ message }: { message: MessageKey }) {
  return (
    <>
      {locales.map((locale) => (
        <span key={locale} lang={locale} style={block}>
          {translate(locale, message)}
        </span>
      ))}
    </>
  );
}
