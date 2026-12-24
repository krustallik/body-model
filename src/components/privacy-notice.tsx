"use client";

import { useI18n } from "@/i18n/i18n-provider";
import { privacyNotice } from "@/modules/account/privacy-notice";
import styles from "./privacy-notice.module.css";

/** The privacy notice, folded. It is shown before registration and in the profile. */
export function PrivacyNotice({ contactEmail }: { contactEmail: string | null }) {
  const { locale } = useI18n();
  const notice = privacyNotice(locale, contactEmail);
  return (
    <details className={styles.notice}>
      <summary>{notice.title}</summary>
      <dl>
        {notice.sections.map(({ title, text }) => <div key={title}><dt>{title}</dt><dd>{text}</dd></div>)}
      </dl>
    </details>
  );
}
