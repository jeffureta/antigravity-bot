import { execSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

export interface ShortcutOptions {
  baseUrl: string;
  siriToken: string;
  geminiModel?: string;
}

function escapeXml(unsafe: string): string {
  return unsafe
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

export function generateAskAntigravityShortcutXml(options: ShortcutOptions): string {
  const askUrl = `${options.baseUrl.replace(/\/+$/, "")}/api/siri/ask`;
  const token = options.siriToken;
  const model = options.geminiModel ?? "gemini-3.8-flash";

  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
    <key>WFWorkflowClientVersion</key>
    <string>2605.0.3</string>
    <key>WFWorkflowIcon</key>
    <dict>
        <key>WFWorkflowIconGlyphNumber</key>
        <integer>59744</integer>
        <key>WFWorkflowIconStartColor</key>
        <integer>4282601983</integer>
    </dict>
    <key>WFWorkflowImportQuestions</key>
    <array>
        <dict>
            <key>ActionIndex</key>
            <integer>2</integer>
            <key>Category</key>
            <string>Parameter</string>
            <key>DefaultValue</key>
            <string></string>
            <key>ParameterKey</key>
            <string>WFTextActionText</string>
            <key>Text</key>
            <string>Paste your Gemini API Key (from Google AI Studio) for offline failover when your Mac is asleep:</string>
        </dict>
    </array>
    <key>WFWorkflowInputContentItemClasses</key>
    <array>
        <string>WFStringContentItem</string>
    </array>
    <key>WFWorkflowActions</key>
    <array>
        <dict>
            <key>WFWorkflowActionIdentifier</key>
            <string>is.workflow.actions.comment</string>
            <key>WFWorkflowActionParameters</key>
            <dict>
                <key>WFCommentActionText</key>
                <string>Ask Antigravity: Primary Antigravity on Mac via Cloudflare Tunnel with automatic offline failover to ${escapeXml(model)}.</string>
            </dict>
        </dict>
        <dict>
            <key>WFWorkflowActionIdentifier</key>
            <string>is.workflow.actions.ask</string>
            <key>WFWorkflowActionParameters</key>
            <dict>
                <key>WFAskActionPrompt</key>
                <string>Ask Antigravity</string>
                <key>WFInputType</key>
                <string>Text</string>
            </dict>
        </dict>
        <dict>
            <key>WFWorkflowActionIdentifier</key>
            <string>is.workflow.actions.gettext</string>
            <key>WFWorkflowActionParameters</key>
            <dict>
                <key>WFTextActionText</key>
                <string>${escapeXml(askUrl)}</string>
            </dict>
        </dict>
        <dict>
            <key>WFWorkflowActionIdentifier</key>
            <string>is.workflow.actions.downloadurl</string>
            <key>WFWorkflowActionParameters</key>
            <dict>
                <key>WFHTTPMethod</key>
                <string>POST</string>
                <key>WFHTTPHeaders</key>
                <dict>
                    <key>Authorization</key>
                    <string>Bearer ${escapeXml(token)}</string>
                    <key>Content-Type</key>
                    <string>application/json</string>
                </dict>
                <key>WFHTTPBodyType</key>
                <string>JSON</string>
                <key>WFJSONValues</key>
                <dict>
                    <key>prompt</key>
                    <string>Provided Input</string>
                </dict>
            </dict>
        </dict>
        <dict>
            <key>WFWorkflowActionIdentifier</key>
            <string>is.workflow.actions.getvalueforkey</string>
            <key>WFWorkflowActionParameters</key>
            <dict>
                <key>WFDictionaryKey</key>
                <string>speech</string>
            </dict>
        </dict>
        <dict>
            <key>WFWorkflowActionIdentifier</key>
            <string>is.workflow.actions.conditional</string>
            <key>WFWorkflowActionParameters</key>
            <dict>
                <key>WFCondition</key>
                <integer>100</integer>
                <key>WFActionSearchResult</key>
                <string>speech</string>
            </dict>
        </dict>
        <dict>
            <key>WFWorkflowActionIdentifier</key>
            <string>is.workflow.actions.speaktext</string>
            <key>WFWorkflowActionParameters</key>
            <dict>
                <key>WFSpeakTextWait</key>
                <true/>
            </dict>
        </dict>
        <dict>
            <key>WFWorkflowActionIdentifier</key>
            <string>is.workflow.actions.comment</string>
            <key>WFWorkflowActionParameters</key>
            <dict>
                <key>WFCommentActionText</key>
                <string>Failover: If Mac is asleep/unreachable (Cloudflare 530), call Gemini Interactions API directly.</string>
            </dict>
        </dict>
        <dict>
            <key>WFWorkflowActionIdentifier</key>
            <string>is.workflow.actions.downloadurl</string>
            <key>WFWorkflowActionParameters</key>
            <dict>
                <key>WFURLActionURL</key>
                <string>https://generativelanguage.googleapis.com/v1beta/interactions</string>
                <key>WFHTTPMethod</key>
                <string>POST</string>
                <key>WFHTTPHeaders</key>
                <dict>
                    <key>Content-Type</key>
                    <string>application/json</string>
                    <key>Api-Revision</key>
                    <string>2026-05-20</string>
                </dict>
                <key>WFHTTPBodyType</key>
                <string>JSON</string>
                <key>WFJSONValues</key>
                <dict>
                    <key>model</key>
                    <string>${escapeXml(model)}</string>
                    <key>system_instruction</key>
                    <string>You are responding via Siri voice. Give 1 to 3 concise, spoken sentences.</string>
                </dict>
            </dict>
        </dict>
    </array>
</dict>
</plist>
`;
}

export function generateAskGeminiShortcutXml(): string {
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
    <key>WFWorkflowClientVersion</key>
    <string>2605.0.3</string>
    <key>WFWorkflowActions</key>
    <array>
        <dict>
            <key>WFWorkflowActionIdentifier</key>
            <string>is.workflow.actions.comment</string>
            <key>WFWorkflowActionParameters</key>
            <dict>
                <key>WFCommentActionText</key>
                <string>Ask Gemini: Fast 1-2s direct voice query to gemini-3.8-flash with thinking_level: low.</string>
            </dict>
        </dict>
        <dict>
            <key>WFWorkflowActionIdentifier</key>
            <string>is.workflow.actions.ask</string>
            <key>WFWorkflowActionParameters</key>
            <dict>
                <key>WFAskActionPrompt</key>
                <string>Ask Gemini</string>
            </dict>
        </dict>
        <dict>
            <key>WFWorkflowActionIdentifier</key>
            <string>is.workflow.actions.downloadurl</string>
            <key>WFWorkflowActionParameters</key>
            <dict>
                <key>WFURLActionURL</key>
                <string>https://generativelanguage.googleapis.com/v1beta/interactions</string>
                <key>WFHTTPMethod</key>
                <string>POST</string>
                <key>WFHTTPHeaders</key>
                <dict>
                    <key>Content-Type</key>
                    <string>application/json</string>
                    <key>Api-Revision</key>
                    <string>2026-05-20</string>
                </dict>
                <key>WFJSONValues</key>
                <dict>
                    <key>model</key>
                    <string>gemini-3.8-flash</string>
                    <key>generation_config</key>
                    <dict>
                        <key>thinking_level</key>
                        <string>low</string>
                    </dict>
                </dict>
            </dict>
        </dict>
        <dict>
            <key>WFWorkflowActionIdentifier</key>
            <string>is.workflow.actions.speaktext</string>
            <key>WFWorkflowActionParameters</key>
            <dict>
                <key>WFSpeakTextWait</key>
                <true/>
            </dict>
        </dict>
    </array>
</dict>
</plist>
`;
}

export function generateChatLoopShortcutXml(options: ShortcutOptions): string {
  const askUrl = `${options.baseUrl.replace(/\/+$/, "")}/api/siri/ask`;
  const token = options.siriToken;

  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
    <key>WFWorkflowClientVersion</key>
    <string>2605.0.3</string>
    <key>WFWorkflowActions</key>
    <array>
        <dict>
            <key>WFWorkflowActionIdentifier</key>
            <string>is.workflow.actions.comment</string>
            <key>WFWorkflowActionParameters</key>
            <dict>
                <key>WFCommentActionText</key>
                <string>Chat with Antigravity: Hands-free 10-turn voice loop. Exit by saying done, stop, or bye.</string>
            </dict>
        </dict>
        <dict>
            <key>WFWorkflowActionIdentifier</key>
            <string>is.workflow.actions.repeat.count</string>
            <key>WFWorkflowActionParameters</key>
            <dict>
                <key>WFRepeatCount</key>
                <integer>10</integer>
            </dict>
        </dict>
        <dict>
            <key>WFWorkflowActionIdentifier</key>
            <string>is.workflow.actions.ask</string>
            <key>WFWorkflowActionParameters</key>
            <dict>
                <key>WFAskActionPrompt</key>
                <string>Anything else?</string>
            </dict>
        </dict>
        <dict>
            <key>WFWorkflowActionIdentifier</key>
            <string>is.workflow.actions.downloadurl</string>
            <key>WFWorkflowActionParameters</key>
            <dict>
                <key>WFURLActionURL</key>
                <string>${escapeXml(askUrl)}</string>
                <key>WFHTTPMethod</key>
                <string>POST</string>
                <key>WFHTTPHeaders</key>
                <dict>
                    <key>Authorization</key>
                    <string>Bearer ${escapeXml(token)}</string>
                    <key>Content-Type</key>
                    <string>application/json</string>
                </dict>
            </dict>
        </dict>
    </array>
</dict>
</plist>
`;
}

export interface MaterializeOptions {
  runner?: (cmd: string) => string;
  signMode?: "anyone" | "people-who-know-me" | "mock" | "none";
}

export async function materializeShortcutFile(
  xmlContent: string,
  options: MaterializeOptions = {},
): Promise<{ data: Buffer; isSigned: boolean }> {
  const signMode = options.signMode ?? (process.platform === "darwin" ? "anyone" : "none");
  if (signMode === "mock") {
    return {
      data: Buffer.from(xmlContent, "utf-8"),
      isSigned: true,
    };
  }

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "sc-mat-"));
  const xmlPath = path.join(tmpDir, "workflow.plist");
  const binPath = path.join(tmpDir, "workflow.bin");
  const signedPath = path.join(tmpDir, "workflow.signed.shortcut");

  fs.writeFileSync(xmlPath, xmlContent, "utf-8");

  const runner = options.runner ?? ((cmd) => execSync(cmd, { encoding: "utf-8" }));

  try {
    // 1. Convert XML plist to Apple binary1 plist
    try {
      runner(`/usr/bin/plutil -convert binary1 "${xmlPath}" -o "${binPath}"`);
    } catch {
      fs.copyFileSync(xmlPath, binPath);
    }

    // 2. Sign with macOS shortcuts CLI if available
    if (signMode !== "none" && process.platform === "darwin") {
      try {
        runner(`/usr/bin/shortcuts sign --mode ${signMode} --input "${binPath}" --output "${signedPath}"`);
        if (fs.existsSync(signedPath)) {
          const data = fs.readFileSync(signedPath);
          return { data, isSigned: true };
        }
      } catch {
        // Fall back to binary1 output
      }
    }

    const data = fs.readFileSync(fs.existsSync(binPath) ? binPath : xmlPath);
    return { data, isSigned: false };
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}
