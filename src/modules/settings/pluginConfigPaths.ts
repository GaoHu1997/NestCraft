/** Windows verbatim prefixes are filesystem details, not user configuration. */
export function cleanPluginPath(value: string): string {
  return value.replace(/\\\\\?\\UNC\\/gi, '\\\\').replace(/\/\/\?\/UNC\//gi, '//')
    .replace(/\\\\\?\\|\/\/\?\//g, '');
}

export function cleanPluginConfigValues(values: Record<string, string>): Record<string, string> {
  return Object.fromEntries(Object.entries(values).map(([key, value]) => [key, cleanPluginPath(value)]));
}

export const JAVA_ADVANCED_CONFIG_KEYS = new Set(['mavenLocalRepo', 'mavenHome', 'gradleUserHome', 'jvmMaxHeapMb']);

export function editPluginConfigValue(plugin: string, previous: Record<string, string>, key: string, value: string): Record<string, string> {
  return { ...previous, [key]: value,
    ...(plugin === 'lsp-java' && key === 'mavenSettingsPath' ? { mavenLocalRepo: '', mavenHome: '' } : {}),
  };
}
