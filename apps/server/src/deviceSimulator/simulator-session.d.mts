import type {
  DeviceSimulatorAction,
  DeviceSimulatorFrame,
} from "@t3tools/contracts/deviceSimulator";

type Action<Tag extends DeviceSimulatorAction["_tag"]> = Omit<
  Extract<DeviceSimulatorAction, { _tag: Tag }>,
  "_tag"
>;

export function createSimulatorSession(): {
  state(): { open: boolean };
  frame(): Promise<Omit<DeviceSimulatorFrame, "models"> | null>;
  capture(
    scale?: "css" | "device",
  ): Promise<{ mimeType: "image/png"; width: number; height: number; data: string }>;
  open(options: Action<"open">): Promise<unknown>;
  configure(options: Action<"configure">): Promise<unknown>;
  goto(url: string): Promise<unknown>;
  tap(target: Action<"tap">): Promise<void>;
  type(text: string): Promise<void>;
  scroll(target: Action<"scroll">): Promise<unknown>;
  press(key: string): Promise<void>;
  back(): Promise<unknown>;
  forward(): Promise<unknown>;
  reload(): Promise<unknown>;
  snapshot(includeDiagnostics?: boolean): Promise<unknown>;
  close(): Promise<void>;
};
