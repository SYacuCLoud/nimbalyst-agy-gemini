// Nimbalyst tools passed to agy. agy loads MCP schemas only up to a fixed token budget and silently
// drops the largest tools past it (google-antigravity/antigravity-cli#1530), so pass a short list and
// compact the schemas. Copied from PR #2005 AGY_MCP_TOOL_ALLOWLIST (feat/gemini-agy-acp).
export const ALLOWLIST = {
  'nimbalyst': [
    'PromptForUserInput', 'developer_git_commit_proposal', 'display_to_user', 'update_session_meta',
    'AskUserQuestion', 'capture_editor_screenshot', 'get_session_edited_files',
  ],
  'nimbalyst-host': [
    'spawn_session', 'send_prompt', 'update_session_board', 'list_spawned_sessions', 'get_session_status',
    'get_session_result', 'get_session_summary', 'get_workstream_overview', 'list_recent_sessions',
    'schedule_wakeup', 'notify_user', 'respond_to_prompt', 'list_queued_prompts', 'consume_session_inbox',
    'get_workstream_edited_files', 'list_worktrees',
  ],
  'nimbalyst-trackers': [
    'tracker_list', 'tracker_get', 'tracker_create', 'tracker_update', 'tracker_add_comment',
    'tracker_link_session', 'tracker_list_types', 'work_radar', 'tracker_get_by_urn', 'tracker_link_file',
  ],
  'nimbalyst-situational': ['searchPages', 'readCollabDoc'],
  // Extension servers (/mcp/ext/<short name>), so agy sessions need no CDP scripts.
  // agy drops tools whose mcp_<server>_<hash>_<tool> name exceeds 64 chars, so keep server keys short.
  'session-tools': ['session-tools_delete_session', 'session-tools_tracker_delete'],
  'nimbalyst-agy-gemini': ['agy-gemini_cancel_turn'],
  'nimbalyst-a2ui-panel': ['a2ui-panel_show'],
};

// Tools whose first sentence is not enough: keep the sentence carrying the constraint agents get wrong.
const KEEP_SENTENCE = {
  PromptForUserInput: /ARRAY OF OBJECTS/,
  display_to_user: /ABSOLUTE path/,
};
// Tools whose whole description is the message format; agents cannot call them from one sentence.
const KEEP_WHOLE = new Set(['a2ui-panel_show']);

const sentences = (s) => String(s ?? '').split(/(?<=[.!?])\s+|\n+/).map((x) => x.trim()).filter(Boolean);

function stripDescriptions(schema) {
  if (Array.isArray(schema)) return schema.map(stripDescriptions);
  if (!schema || typeof schema !== 'object') return schema;
  const out = {};
  for (const [k, v] of Object.entries(schema)) {
    if (k === 'description' && typeof v === 'string') continue;
    // `properties` maps names to schemas; a property may itself be named "description".
    out[k] = k === 'properties' && v && typeof v === 'object'
      ? Object.fromEntries(Object.entries(v).map(([p, s]) => [p, stripDescriptions(s)]))
      : stripDescriptions(v);
  }
  return out;
}

/** Top-level description -> first sentence (+ the key constraint for a few tools); nested descriptions dropped. */
export function compactTool(tool) {
  const all = sentences(tool.description);
  const keep = [all[0]];
  const re = KEEP_SENTENCE[tool.name];
  const extra = re && all.find((s) => re.test(s));
  if (extra && extra !== all[0]) keep.push(extra);
  const description = KEEP_WHOLE.has(tool.name) ? tool.description : keep.filter(Boolean).join(' ');
  return { ...tool, description, inputSchema: stripDescriptions(tool.inputSchema) };
}
