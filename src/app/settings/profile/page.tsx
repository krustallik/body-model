import type { Metadata } from "next";
import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { ProfileClient } from "./profile-client";
import { getEnv } from "@/lib/env";
import { getAuthenticatedUser } from "@/modules/auth/access";

export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: "Profile settings · BodyCast",
  description: "Manage the personal inputs and weight goal used by BodyCast.",
};

export default async function ProfilePage({ searchParams }: { searchParams: Promise<{ tab?: string | string[] }> }) {
  const user = await getAuthenticatedUser(await headers());
  if (!user) redirect("/login");
  if (user.passwordChangeRequired) redirect("/password-setup");
  const { tab } = await searchParams;
  return <ProfileClient accountEmail={user.email} contactEmail={getEnv().BODYCAST_CONTACT_EMAIL ?? null} initialTab={tab === "trainer" ? "trainer" : "profile"} />;
}
