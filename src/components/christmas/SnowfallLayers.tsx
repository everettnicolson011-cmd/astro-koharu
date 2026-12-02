import { useMotionLevel } from '@hooks/useMotionLevel';
import { useStore } from '@nanostores/react';
import { christmasEnabled, initChristmasState } from '@store/christmas';
import { type ComponentProps, lazy, Suspense, useEffect, useState } from 'react';

const SnowfallCanvas = lazy(() => import('./SnowfallCanvas').then(({ SnowfallCanvas }) => ({ default: SnowfallCanvas })));
type Props = Omit<ComponentProps<typeof SnowfallCanvas>, 'zIndex' | 'layerPosition'>;

export function SnowfallLayers(props: Props) {
  const enabled = useStore(christmasEnabled);
  const reduced = useMotionLevel() === 'reduced';
  const [visible, setVisible] = useState(false);

  useEffect(() => {
    initChristmasState();
    const syncVisibility = () => setVisible(!document.hidden);
    syncVisibility();
    document.addEventListener('visibilitychange', syncVisibility);
    return () => document.removeEventListener('visibilitychange', syncVisibility);
  }, []);

  if (!visible || !enabled || reduced) return null;

  return (
    <Suspense fallback={null}>
      <SnowfallCanvas {...props} zIndex={1} layerPosition="background" />
      <SnowfallCanvas {...props} zIndex={50} layerPosition="foreground" />
    </Suspense>
  );
}
