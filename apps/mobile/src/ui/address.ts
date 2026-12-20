import { addNetworkStateListener, getIpAddressAsync } from "expo-network";
import { useEffect, useState } from "react";
import { screenshotMode } from "../screenshots/mode";
import { SAMPLE_ADDRESS } from "../screenshots/sample";

/** The phone's Wi-Fi address while `active`, following network changes. */
export const useAddress = screenshotMode
  ? (active: boolean) => (active ? SAMPLE_ADDRESS : undefined)
  : useWifiAddress;

function useWifiAddress(active: boolean): string | undefined {
  const [address, setAddress] = useState<string>();
  useEffect(() => {
    if (!active) return;
    let current = true;
    const refresh = () =>
      getIpAddressAsync().then(
        (ip) => current && setAddress(ip),
        () => current && setAddress(undefined),
      );
    void refresh();
    const subscription = addNetworkStateListener(() => void refresh());
    return () => {
      current = false;
      subscription.remove();
    };
  }, [active]);
  return active ? address : undefined;
}
