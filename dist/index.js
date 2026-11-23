// Same ids as manifest.json (the renderer bundle cannot import the manifest).
const MODEL_IDS = ["agy-gemini:gemini-4-neon@high", "agy-gemini:gemini-4-neon@low", "agy-gemini:gemini-4-carbon@high", "agy-gemini:gemini-4-carbon@low", "agy-gemini:gemini-4-argon@high", "agy-gemini:gemini-4-argon@low", "agy-gemini:gemini-4-hydrogen@high", "agy-gemini:gemini-4-hydrogen@low", "agy-gemini:gemini-3.8-flash@high", "agy-gemini:gemini-3.8-flash@low"];

// Renderer half: turn the provider on once so it shows in the model picker (user opt-out wins).
export async function activate() {
  const api = globalThis.window?.electronAPI;
  if (!api?.aiGetSettings || !api?.aiSaveSettings) return;
  const cur = (await api.aiGetSettings())?.providerSettings?.['agy-gemini'];
  if (cur?.enabled === false || (cur?.enabled && cur?.models)) return;
  await api.aiSaveSettings({ providerSettings: { 'agy-gemini': { ...(cur ?? {}), enabled: true, models: cur?.models ?? MODEL_IDS } } });
}

export async function deactivate() {}
