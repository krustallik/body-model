import { notFound } from "next/navigation";
import { BodyMapB2IphoneQaHarness } from "@/components/body-map/b2-iphone-qa-harness";

export const dynamic = "force-dynamic";

export default function BodyMapIphoneQaPage() {
  if (process.env.BODYCAST_B2_IPHONE_QA_ENABLED !== "1") notFound();
  return <BodyMapB2IphoneQaHarness />;
}
