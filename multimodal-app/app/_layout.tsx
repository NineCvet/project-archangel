import { DarkTheme, DefaultTheme, ThemeProvider } from '@react-navigation/native';
import { useFonts } from 'expo-font';
import { Stack } from 'expo-router';
import { StatusBar } from 'expo-status-bar';
import 'react-native-reanimated';

import { useColorScheme } from '@/hooks/useColorScheme';

export default function RootLayout() {
  const colorScheme = useColorScheme();
  const [loaded] = useFonts({
    SpaceMono: require('../assets/fonts/SpaceMono-Regular.ttf'),
  });

  if (!loaded) {
    return null;
  }

  return (
    <ThemeProvider value={colorScheme === 'dark' ? DarkTheme : DefaultTheme}>
      <Stack>
        <Stack.Screen name="(tabs)" options={{ headerShown: false }} />
        <Stack.Screen name="scan" options={{ headerShown: false, presentation: 'modal' }} />
        <Stack.Screen name="find" options={{ headerShown: false, presentation: 'modal' }} />
        <Stack.Screen name="assistant" options={{ headerShown: false }} />
        <Stack.Screen name="detect" options={{ headerShown: false, presentation: 'modal' }} />
        <Stack.Screen name="room-view" options={{ headerShown: false }} />
        <Stack.Screen name="scan-view" options={{ headerShown: false }} />
        <Stack.Screen name="test-lab" options={{ headerShown: false }} />
        <Stack.Screen name="+not-found" />
      </Stack>
      <StatusBar style="auto" />
    </ThemeProvider>
  );
}
