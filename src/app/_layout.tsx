import { Stack } from 'expo-router';
import { StatusBar } from 'expo-status-bar';
import { useState } from 'react';
import { View } from 'react-native';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import { EngineHost } from '../engine/Engine';
import { SelfTestInner, selftestConfig } from './selftest';
import { AppProvider, useApp } from '../lib/store';
import { useColors } from '../lib/theme';

function Root() {
  const { ready } = useApp();
  const c = useColors();
  const [selftestDone, setSelftestDone] = useState(false);
  if (!ready) return <View style={{ flex: 1, backgroundColor: c.bg }} />;
  if (selftestConfig() && !selftestDone) {
    return (
      <>
        <SelfTestInner onDone={() => setSelftestDone(true)} />
        <EngineHost />
      </>
    );
  }
  return (
    <>
      <StatusBar style={c.isDark ? 'light' : 'dark'} />
      <Stack screenOptions={{ headerShown: false, contentStyle: { backgroundColor: c.bg } }}>
        <Stack.Screen name="index" />
        <Stack.Screen name="setup" />
        <Stack.Screen name="settings" />
        <Stack.Screen name="tools" />
        <Stack.Screen name="artifact" options={{ presentation: 'fullScreenModal', animation: 'slide_from_bottom' }} />
        <Stack.Screen
          name="models"
          options={{
            presentation: 'formSheet',
            sheetAllowedDetents: [0.92],
            sheetGrabberVisible: true,
            sheetCornerRadius: 22,
            contentStyle: { backgroundColor: c.bg },
          }}
        />
        <Stack.Screen
          name="usage"
          options={{
            presentation: 'formSheet',
            sheetAllowedDetents: [0.6],
            sheetGrabberVisible: true,
            sheetCornerRadius: 22,
            contentStyle: { backgroundColor: c.bg },
          }}
        />
      </Stack>
      <EngineHost />
    </>
  );
}

export default function Layout() {
  return (
    <SafeAreaProvider>
      <AppProvider>
        <Root />
      </AppProvider>
    </SafeAreaProvider>
  );
}
