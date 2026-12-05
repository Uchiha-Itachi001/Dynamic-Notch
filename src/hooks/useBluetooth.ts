import { useEffect, useState } from "react";
import { tauriBridge } from "../services/tauriBridge";
import type { BluetoothDevice } from "../types";

function sameDevices(previous: BluetoothDevice[], next: BluetoothDevice[]) {
  return previous.length === next.length && previous.every((device, index) => {
    const other = next[index];
    return device.id === other.id && device.name === other.name
      && device.connected === other.connected && device.battery_percent === other.battery_percent
      && device.device_type === other.device_type;
  });
}

export const useBluetooth = () => {
  const [devices, setDevices] = useState<BluetoothDevice[]>([]);

  useEffect(() => {
    let disposed = false;
    let receivedUpdate = false;
    let unlisten: (() => void) | undefined;
    let fallback: number | undefined;
    const update = (list: BluetoothDevice[]) => {
      setDevices((current) => sameDevices(current, list) ? current : list);
    };

    const readSnapshot = async () => {
      try {
        const list = await tauriBridge.getBluetoothDevices();
        if (!disposed && !receivedUpdate) update(list);
      } catch (error) {
        if (!disposed) console.error("Could not read Bluetooth devices:", error);
      }
    };
    const poll = async () => {
      await readSnapshot();
      if (!disposed && !receivedUpdate) fallback = window.setTimeout(poll, 2000);
    };

    const subscribe = async () => {
      try {
        const stop = await tauriBridge.onBluetoothDevicesUpdated((list) => {
          if (disposed) return;
          receivedUpdate = true;
          update(list);
        });
        if (disposed) {
          stop();
          return;
        }
        unlisten = stop;
      } catch {
        if (!disposed) void poll();
        return;
      }
      if (!receivedUpdate) await readSnapshot();
    };

    void subscribe();
    return () => {
      disposed = true;
      unlisten?.();
      window.clearTimeout(fallback);
    };
  }, []);

  const activeDevice = devices.find((device) => device.connected) ?? null;
  return { devices, activeDevice, isConnected: activeDevice !== null };
};
