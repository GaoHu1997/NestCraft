import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cleanPluginPath, cleanPluginConfigValues, editPluginConfigValue, JAVA_ADVANCED_CONFIG_KEYS } from './pluginConfigPaths.ts';

test('plugin paths remove both verbatim forms without damaging UNC or ordinary paths', () => {
  for (const [raw, expected] of [
    [String.raw`\\?\D:\jdk`, String.raw`D:\jdk`],
    ['//?/D:/jdk', 'D:/jdk'],
    [String.raw`\\?\UNC\server\share`, String.raw`\\server\share`],
    ['//?/UNC/server/share', '//server/share'],
    [String.raw`\\server\share`, String.raw`\\server\share`],
    ['/usr/bin/python', '/usr/bin/python'],
  ]) assert.equal(cleanPluginPath(raw), expected);
});
test('path lists and plugin summaries also lose filesystem prefixes', () => {
  assert.equal(cleanPluginPath('JDK: //?/D:/jdk · repo: //?/E:/repo'), 'JDK: D:/jdk · repo: E:/repo');
  assert.deepEqual(cleanPluginConfigValues({ extraPaths: '//?/D:/a;//?/E:/b', jvmMaxHeapMb: '1536' }), { extraPaths: 'D:/a;E:/b', jvmMaxHeapMb: '1536' });
});
test('Java primary configuration is JDK plus settings, not derived overrides', () => {
  assert(!JAVA_ADVANCED_CONFIG_KEYS.has('jdkHome'));
  assert(!JAVA_ADVANCED_CONFIG_KEYS.has('mavenSettingsPath'));
  assert(JAVA_ADVANCED_CONFIG_KEYS.has('mavenLocalRepo'));
  assert(JAVA_ADVANCED_CONFIG_KEYS.has('mavenHome'));
});

test('typing or picking settings replaces stale derived overrides but preserves unrelated fields', () => {
  const old = { jdkHome: 'D:/jdk', mavenLocalRepo: 'D:/stale', mavenHome: 'D:/old', jvmMaxHeapMb: '2048' };
  assert.deepEqual(editPluginConfigValue('lsp-java', old, 'mavenSettingsPath', 'D:/new.xml'), { ...old, mavenSettingsPath: 'D:/new.xml', mavenLocalRepo: '', mavenHome: '' });
  assert.equal(old.mavenLocalRepo, 'D:/stale');
});
