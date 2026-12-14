import type { MirrorClientControlMessage, MirrorWsConnection } from "../device-mirror/ws-server.js";
import { phoneRequestScope } from "../phone-use/discovery-operations.js";
import type { PhoneJobCollector } from "../phone-use/collector.js";
import { PhoneUseError } from "../phone-use/types.js";
import type { HardwareControl, HostHardwareLeaseManager, HostHardwareLeaseSnapshot } from "./lease-manager.js";

export async function pauseForTakeover(collector: PhoneJobCollector, ownerId: string) {
  try {
    await collector.pauseCollection(ownerId);
  } catch (error) {
    if (!(error instanceof PhoneUseError && error.code === "collect_session_not_found")) throw error;
  }
}

export function guardMirrorControls(
  connection: MirrorWsConnection,
  lease: HostHardwareLeaseSnapshot,
  manager: HostHardwareLeaseManager,
  collector: PhoneJobCollector,
): MirrorWsConnection {
  const { ownerId, sessionDigest } = lease;
  const owner = JSON.stringify([ownerId, sessionDigest]);
  async function acquire() {
    if (!(await manager.verify(lease)) || connection.closed) {
      connection.close(1008, "hardware_lease_invalid");
      return undefined;
    }
    return manager.acquireControl(
      { channel: "device-mirror", ownerId, sessionDigest },
      interrupted => interrupted
        ? phoneRequestScope.run({ owner }, () => pauseForTakeover(collector, ownerId))
        : Promise.resolve(),
    );
  }
  return {
    ...connection,
    get closed() { return connection.closed; },
    onControlMessage(handle) {
      // The native daemon already merges rapid drag/scroll updates. Share one
      // writer across the burst and retain it through the last acknowledgment.
      let batch: Promise<HardwareControl | undefined> | undefined;
      let pending = 0;
      async function dispatch(message: MirrorClientControlMessage) {
        pending++;
        let control: HardwareControl | undefined;
        try {
          batch ??= acquire();
          control = await batch;
          if (control && !connection.closed && !control.signal.aborted && manager.snapshot()?.leaseId === lease.leaseId) {
            await handle(message);
          }
        } catch {
          connection.sendJson({ type: "control-ack", ok: false, error: "hardware_control_busy" });
        } finally {
          if (--pending === 0) {
            batch = undefined;
            control?.release();
          }
        }
      }
      connection.onControlMessage(message => {
        if (connection.closed || manager.snapshot()?.leaseId !== lease.leaseId) {
          connection.close(1008, "hardware_lease_invalid");
          return;
        }
        if (message.type === "ping" || message.type === "setSingleWindow" || message.type === "syncAnchor") {
          handle(message);
          return;
        }
        if (message.type === "pointerMove" && message.buttons === 0) return;
        if (pending >= 128 && (message.type === "pointerMove" || message.type === "wheel")) return;
        if (pending >= 256) {
          connection.close(1008, "control_overflow");
          return;
        }
        void dispatch(message);
      });
    },
  };
}
