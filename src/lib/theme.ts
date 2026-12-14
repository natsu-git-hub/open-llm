import { useColorScheme } from 'react-native';
import { useApp } from './store';

export type Colors = {
  bg: string;
  panel: string;
  surface: string;
  surfaceStrong: string;
  text: string;
  muted: string;
  faint: string;
  border: string;
  code: string;
  accent: string;
  onAccent: string;
  selected: string;
  danger: string;
  success: string;
  scrim: string;
  star: string;
};

const light: Colors = {
  bg: '#FFFFFF',
  panel: '#FAFAFA',
  surface: '#F3F3F5',
  surfaceStrong: '#EAEAEE',
  text: '#18181B',
  muted: '#5F5F68',
  faint: '#A1A1AA',
  border: '#E4E4E7',
  code: '#F8F8F9',
  accent: '#2F5BEA',
  onAccent: '#FFFFFF',
  selected: '#EEF2FF',
  danger: '#C42B1C',
  success: '#0F7A3D',
  scrim: 'rgba(0,0,0,0.38)',
  star: '#E8A317',
};

const dark: Colors = {
  bg: '#111113',
  panel: '#16161A',
  surface: '#1E1E22',
  surfaceStrong: '#26262C',
  text: '#EDEDEF',
  muted: '#A1A1AA',
  faint: '#6B6B73',
  border: '#2E2E34',
  code: '#0A0A0C',
  accent: '#8AA4FF',
  onAccent: '#0B0B0D',
  selected: '#222631',
  danger: '#FF6B5E',
  success: '#4ADE80',
  scrim: 'rgba(0,0,0,0.55)',
  star: '#E8A317',
};

export const mono = 'Menlo';

export function useColors(): Colors & { isDark: boolean } {
  const system = useColorScheme();
  const { settings } = useApp();
  const pref = settings.theme;
  const isDark = pref === 'dark' || (pref === 'system' && system === 'dark');
  return { ...(isDark ? dark : light), isDark };
}
