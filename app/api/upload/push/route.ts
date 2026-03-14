import { NextRequest, NextResponse } from "next/server";
import { getSession } from "@/lib/session";
import { prisma } from "@/lib/prisma";
import AdmZip from "adm-zip";
import simpleGit from "simple-git";
import path from "path";
import fs from "fs";
import os from "os";

export async function POST(request: NextRequest) {
  const session = await getSession();
  if (!session?.user) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const logs: string[] = [];
  let jobId: string | null = null;
  let tempDir: string | null = null;

  try {
    const formData = await request.formData();
    const file = formData.get("file") as File | null;
    const repoFullName = formData.get("repoFullName") as string | null;

    if (!file || !repoFullName) {
      return NextResponse.json({ error: "File and repository name are required" }, { status: 400 });
    }

    logs.push(`Starting upload for ${repoFullName}`);

    // Create job record
    const job = await prisma.uploadJob.create({
      data: {
        userId: session.user.id,
        repoFullName,
        repoUrl: `https://github.com/${repoFullName}`,
        status: "uploading",
        log: JSON.stringify(logs),
      },
    });
    jobId = job.id;

    // Update helper
    const updateJob = async (status: string, extraLogs: string[] = [], errorMessage?: string) => {
      logs.push(...extraLogs);
      await prisma.uploadJob.update({
        where: { id: jobId! },
        data: {
          status,
          log: JSON.stringify(logs),
          ...(errorMessage ? { errorMessage } : {}),
          ...(status === "done" || status === "error" ? { finishedAt: new Date() } : {}),
        },
      });
    };

    // 1. Extract zip
    await updateJob("extracting", ["Extracting zip file..."]);

    const buffer = Buffer.from(await file.arrayBuffer());
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "gitpush-"));
    const zip = new AdmZip(buffer);
    zip.extractAllTo(tempDir, true);

    // Check if zip contains a single root folder
    const entries = fs.readdirSync(tempDir);
    let workDir = tempDir;
    if (entries.length === 1) {
      const singleEntry = path.join(tempDir, entries[0]);
      if (fs.statSync(singleEntry).isDirectory()) {
        workDir = singleEntry;
      }
    }

    logs.push(`Extracted to temp directory (${fs.readdirSync(workDir).length} items)`);

    // 2. Git init
    await updateJob("git_init", ["Initializing git repository..."]);

    const git = simpleGit(workDir);
    await git.init();
    await git.addConfig("user.email", "gitpush@noreply.github.com");
    await git.addConfig("user.name", "GitPush");

    logs.push("Git initialized");

    // 2.5. Auto-generate .gitignore if not present
    const gitignorePath = path.join(workDir, ".gitignore");
    const defaultIgnorePatterns = [
      "# Dependencies",
      "node_modules/",
      "vendor/",
      ".pnp/",
      ".pnp.js",
      "",
      "# Environment & Secrets",
      ".env",
      ".env.*",
      "!.env.example",
      ".env.local",
      ".env.production",
      ".env.development",
      "",
      "# IDE & OS",
      ".idea/",
      ".vscode/",
      "*.swp",
      "*.swo",
      ".DS_Store",
      "Thumbs.db",
      "",
      "# Build output",
      ".next/",
      "dist/",
      "build/",
      "out/",
      "__pycache__/",
      "*.pyc",
      "",
      "# Logs",
      "*.log",
      "npm-debug.log*",
      "",
      "# Misc",
      ".cache/",
      "coverage/",
    ];

    if (!fs.existsSync(gitignorePath)) {
      // No .gitignore exists, create one
      fs.writeFileSync(gitignorePath, defaultIgnorePatterns.join("\n") + "\n");
      logs.push("Auto-generated .gitignore (node_modules, .env, etc excluded)");
    } else {
      // .gitignore exists, ensure critical patterns are present
      const existing = fs.readFileSync(gitignorePath, "utf-8");
      const missingPatterns: string[] = [];

      if (!existing.includes("node_modules")) missingPatterns.push("node_modules/");
      if (!existing.includes(".env")) missingPatterns.push(".env", ".env.*", "!.env.example");

      if (missingPatterns.length > 0) {
        const append = "\n# Auto-added by GitPush\n" + missingPatterns.join("\n") + "\n";
        fs.appendFileSync(gitignorePath, append);
        logs.push(`Added missing rules to .gitignore: ${missingPatterns.join(", ")}`);
      }
    }

    // Delete node_modules and .env files from extracted directory (safety net)
    const dangerousPaths = ["node_modules", ".env", ".env.local", ".env.production", ".env.development"];
    for (const dangerous of dangerousPaths) {
      const fullPath = path.join(workDir, dangerous);
      if (fs.existsSync(fullPath)) {
        fs.rmSync(fullPath, { recursive: true, force: true });
        logs.push(`Removed ${dangerous} from upload (security)`);
      }
    }

    // 3. Commit
    await updateJob("committing", ["Adding files and creating initial commit..."]);

    await git.add(".");
    await git.commit("Initial commit via GitPush");

    logs.push("Initial commit created");

    // 4. Push
    await updateJob("pushing", ["Pushing to GitHub..."]);

    const remoteUrl = `https://x-access-token:${session.user.accessToken}@github.com/${repoFullName}.git`;
    
    try {
      await git.removeRemote("origin");
    } catch {
      // remote might not exist yet
    }
    await git.addRemote("origin", remoteUrl);

    // Force push to main branch
    await git.branch(["-M", "main"]);
    await git.push("origin", "main", ["--force"]);

    logs.push("Successfully pushed to GitHub!");

    // 5. Done
    await updateJob("done", ["Upload complete!"]);

    return NextResponse.json({
      success: true,
      jobId,
      repoUrl: `https://github.com/${repoFullName}`,
      logs,
    });
  } catch (error: any) {
    console.error("Upload/Push error:", error);

    const errorMessage = error?.message || "Unknown error occurred";
    logs.push(`Error: ${errorMessage}`);

    if (jobId) {
      await prisma.uploadJob.update({
        where: { id: jobId },
        data: {
          status: "error",
          errorMessage,
          log: JSON.stringify(logs),
          finishedAt: new Date(),
        },
      });
    }

    return NextResponse.json(
      { error: errorMessage, jobId, logs },
      { status: 500 }
    );
  } finally {
    // Cleanup temp directory
    if (tempDir && fs.existsSync(tempDir)) {
      try {
        fs.rmSync(tempDir, { recursive: true, force: true });
      } catch {
        // ignore cleanup errors
      }
    }
  }
}
