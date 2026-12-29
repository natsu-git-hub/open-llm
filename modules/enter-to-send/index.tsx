import { requireNativeView } from 'expo';
import { Platform, View, type ViewProps } from 'react-native';

type Props = ViewProps & { enabled?: boolean; onSubmit: () => void };

const NativeView = Platform.OS === 'ios' ? requireNativeView<Props>('EnterToSend') : null;

/** Hardware keyboard: Return calls onSubmit, Shift+Return adds a newline. A plain View elsewhere. */
export function EnterToSend({ onSubmit, enabled = true, ...rest }: Props) {
  if (!NativeView) return <View {...rest} />;
  return <NativeView {...rest} enabled={enabled} onSubmit={onSubmit} />;
}
