import { getSession } from "@/lib/session";
import SettingsPageClient from "./SettingsPageClient";

export default async function SettingsPage() {
  const session = await getSession();
  if (!session || !session.user) return null;

  return (
    <SettingsPageClient
      username={session.user.username}
      avatarUrl={session.user.avatarUrl}
      maxUploadMb={process.env.MAX_UPLOAD_SIZE_MB || "50"}
    />
  );
}
