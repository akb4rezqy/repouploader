import { NextRequest, NextResponse } from "next/server";
import { getSession } from "@/lib/session";

export async function POST(request: NextRequest) {
  const session = await getSession();
  if (!session?.user) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  try {
    const { name, private: isPrivate } = await request.json();

    if (!name || typeof name !== "string") {
      return NextResponse.json({ error: "Repository name is required" }, { status: 400 });
    }

    const res = await fetch("https://api.github.com/user/repos", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${session.user.accessToken}`,
        Accept: "application/vnd.github+json",
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        name: name.trim(),
        private: !!isPrivate,
        auto_init: false,
      }),
    });

    const data = await res.json();

    if (!res.ok) {
      return NextResponse.json(
        { error: data.message || "Failed to create repository" },
        { status: res.status }
      );
    }

    return NextResponse.json({
      repo: {
        id: data.id,
        name: data.name,
        full_name: data.full_name,
        private: data.private,
        html_url: data.html_url,
      },
    });
  } catch (error) {
    console.error("Create repo error:", error);
    return NextResponse.json({ error: "Failed to create repository" }, { status: 500 });
  }
}
