// Renderer half: turn the provider on once so it shows in the model picker (user opt-out wins).
export async function activate() {
  const api = globalThis.window?.electronAPI;
  if (!api?.aiGetSettings || !api?.aiSaveSettings) return;
  const cur = (await api.aiGetSettings())?.providerSettings?.['agy-gemini'];
  if (cur?.enabled === false || (cur?.enabled && cur?.models)) return;
  await api.aiSaveSettings({ providerSettings: { 'agy-gemini': { ...(cur ?? {}), enabled: true, models: cur?.models ?? ['agy-gemini:default'] } } });
}

export async function deactivate() {}
