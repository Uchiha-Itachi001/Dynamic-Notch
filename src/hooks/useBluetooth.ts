import { useEffect, useState } from "react";
import { tauriBridge } from "../services/tauriBridge";
import type { BluetoothDevice } from "../types";

export const useBluetooth = () => {
  const [devices, setDevices] = useState<BluetoothDevice[]>([]);

  useEffect(() => {
    let disposed = false;
    let receivedUpdate = false;
    let unlisten: (() => void) | undefined;
    let fallback: number | undefined;

    const readSnapshot = async () => {
      try {
        const list = await tauriBridge.getBluetoothDevices();
        if (!disposed && !receivedUpdate) setDevices(list);
      } catch (error) {
        console.error("Could not read Bluetooth devices:", error);
      }
    };

    const subscribe = async () => {
      try {
        const stop = await tauriBridge.onBluetoothDevicesUpdated((list) => {
          if (disposed) return;
          receivedUpdate = true;
          setDevices(list);
        });
        if (disposed) {
          stop();
          return;
        }
        unlisten = stop;
      } catch {
        if (disposed) return;
        fallback = window.setInterval(readSnapshot, 2000);
      }
      await readSnapshot();
    };

    void subscribe();
    return () => {
      disposed = true;
      unlisten?.();
      window.clearInterval(fallback);
    };
  }, []);

  const activeDevice = devices.find((device) => device.connected) ?? null;
  return { devices, activeDevice, isConnected: activeDevice !== null };
};
