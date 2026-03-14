import { NextRequest, NextResponse } from "next/server";
import { getIronSession } from "iron-session";
import { sessionOptions, SessionData } from "@/lib/session";
import prisma from "@/lib/prisma";
import { cookies } from "next/headers";

export async function GET(request: NextRequest) {
  const { searchParams } = new URL(request.url);
  const code = searchParams.get("code");

  if (!code) {
    return NextResponse.redirect(`${process.env.NEXT_PUBLIC_BASE_URL}?error=oauth_failed`);
  }

  try {
    // 1. Exchange code for access token
    const tokenResponse = await fetch("https://github.com/login/oauth/access_token", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Accept: "application/json",
      },
      body: JSON.stringify({
        client_id: process.env.GITHUB_CLIENT_ID,
        client_secret: process.env.GITHUB_CLIENT_SECRET,
        code,
      }),
    });

    const tokenData = await tokenResponse.json();

    if (tokenData.error) {
      console.error("Token exchange error:", tokenData.error);
      return NextResponse.redirect(`${process.env.NEXT_PUBLIC_BASE_URL}?error=oauth_failed`);
    }

    const accessToken = tokenData.access_token;

    // 2. Fetch user profile from GitHub
    const userResponse = await fetch("https://api.github.com/user", {
      headers: {
        Authorization: `Bearer ${accessToken}`,
      },
    });

    const userData = await userResponse.json();

    // 3. Save or update user in database
    const user = await prisma.user.upsert({
      where: { githubId: String(userData.id) },
      update: {
        username: userData.login,
        avatarUrl: userData.avatar_url,
      },
      create: {
        githubId: String(userData.id),
        username: userData.login,
        avatarUrl: userData.avatar_url,
      },
    });

    // 4. Create session
    const response = NextResponse.redirect(`${process.env.NEXT_PUBLIC_BASE_URL}/dashboard`);
    const session = await getIronSession<SessionData>(await cookies(), sessionOptions);
    
    session.user = {
      id: user.id,
      username: user.username,
      avatarUrl: user.avatarUrl,
      accessToken: accessToken,
    };
    
    await session.save();

    return response;
  } catch (error) {
    console.error("OAuth Callback Error:", error);
    return NextResponse.redirect(`${process.env.NEXT_PUBLIC_BASE_URL}?error=oauth_failed`);
  }
}
