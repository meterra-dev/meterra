import type { Metadata } from "next";
import { Dashboard } from "@/components/dashboard/Dashboard";
import { FACTORY } from "@/lib/site";

export const metadata: Metadata = { alternates: { canonical: "/app" },
  title: "Dashboard",
  description: "Fund your Meterra vault, set spending limits, add agents and watch every GPU purchase.",
};

export default function AppPage() {
  return <Dashboard factory={FACTORY} />;
}
