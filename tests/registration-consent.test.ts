import { describe, expect, it } from "vitest";
import { REGISTRATION_CONSENT_TEXT, REGISTRATION_CONSENT_VERSION, RegistrationConsentSchema } from "@/modules/auth/registration-consent";

describe("registration consent", () => {
  it("accepts only an explicit acceptance of the current version", () => {
    expect(RegistrationConsentSchema.safeParse({ consentAccepted: true, consentVersion: REGISTRATION_CONSENT_VERSION }).success).toBe(true);
    expect(RegistrationConsentSchema.safeParse({ consentAccepted: false, consentVersion: REGISTRATION_CONSENT_VERSION }).success).toBe(false);
    expect(RegistrationConsentSchema.safeParse({ consentVersion: REGISTRATION_CONSENT_VERSION }).success).toBe(false);
    expect(RegistrationConsentSchema.safeParse({ consentAccepted: true, consentVersion: "registration-consent-v1" }).success).toBe(false);
  });

  it("gives the same paragraphs in Ukrainian and English", () => {
    expect(REGISTRATION_CONSENT_TEXT.uk.paragraphs).toHaveLength(REGISTRATION_CONSENT_TEXT.en.paragraphs.length);
    expect(REGISTRATION_CONSENT_TEXT.uk.checkbox.length).toBeGreaterThan(0);
  });
});
