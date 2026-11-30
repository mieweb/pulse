import { router, useIsFocused } from 'expo-router';

import { ScreenFocusProvider } from '@/core/navigation/focus';
import { EndpointManager } from '@/features/endpoints/endpoint-manager';
import { endpointManager } from '@/features/endpoints/endpoint-manager-service';
import { useDestinations } from '@/features/upload/pairing/use-destinations';

export default function EndpointsRoute() {
  const focused = useIsFocused();
  const { destinations } = useDestinations();
  const count = destinations.length;
  return (
    <ScreenFocusProvider focused={focused}>
      <EndpointManager
        service={endpointManager}
        onClose={() => (router.canGoBack() ? router.back() : router.replace('/'))}
        legacyLinks={count}
        onOpenLinks={() =>
          router.push({ pathname: '/destinations', params: { count: String(count) } })
        }
      />
    </ScreenFocusProvider>
  );
}
