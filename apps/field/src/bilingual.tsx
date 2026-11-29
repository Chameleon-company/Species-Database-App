import { locales, translate, type MessageKey } from "@sda/i18n/translate";

export function Bilingual({ message }: { message: MessageKey }) {
  return (
    <>
      {locales.map((locale) => (
        <span key={locale} lang={locale} class="block">
          {translate(locale, message)}
        </span>
      ))}
    </>
  );
}
