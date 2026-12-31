import { useColorScheme, useWindowDimensions } from 'react-native'
import { palette } from '../shared/palette'

// Inter and JetBrains Mono, the web app's two faces.
export const font = {
  regular: 'Inter_400Regular',
  medium: 'Inter_500Medium',
  semi: 'Inter_600SemiBold',
  bold: 'Inter_700Bold',
  mono: 'JetBrainsMono_500Medium',
  monoBold: 'JetBrainsMono_700Bold',
}

export function useTheme() {
  return palette(useColorScheme() === 'dark')
}

/** Two columns from about 680pt wide: tablets and an unfolded phone. */
export function useWide() {
  return useWindowDimensions().width >= 680
}
