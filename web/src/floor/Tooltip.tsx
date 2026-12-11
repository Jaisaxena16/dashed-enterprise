// One small hover label for the floor (task tiles, the approvals orb).
import { memo, useLayoutEffect, useState } from 'react';
import { Html } from '@react-three/drei';
import type { FloorRuntime, TooltipRequest } from './runtime.ts';

export const Tooltip = memo(function Tooltip({ runtime }: { runtime: FloorRuntime }) {
  const [tip, setTip] = useState<TooltipRequest | null>(null);
  useLayoutEffect(() => {
    runtime.showTooltip = (req) => setTip(req);
    runtime.hideTooltip = (owner) => setTip((cur) => (cur && cur.owner === owner ? null : cur));
    return () => {
      runtime.showTooltip = () => undefined;
      runtime.hideTooltip = () => undefined;
    };
  }, [runtime]);
  if (!tip) return null;
  return (
    <group position={[tip.x, tip.y, tip.z]}>
      <Html zIndexRange={[30, 0]} wrapperClass="floor-html" style={{ transform: 'translate3d(-50%, calc(-100% - 8px), 0)' }}>
        <div className="floor-tip" role="tooltip">
          {tip.text}
        </div>
      </Html>
    </group>
  );
});
