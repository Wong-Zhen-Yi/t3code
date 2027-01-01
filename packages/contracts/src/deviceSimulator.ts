import * as Schema from "effect/Schema";
import { ThreadId } from "./baseSchemas.ts";

const Url = Schema.String.check(Schema.isMaxLength(4096));
const Model = Schema.String.check(Schema.isMaxLength(64));
const Appearance = Schema.Literals(["light", "dark"]);
const ReducedMotion = Schema.Literals(["no-preference", "reduce"]);
const Dimension = Schema.Int.check(Schema.isGreaterThan(0));
const Dimensions = Schema.Struct({ width: Dimension, height: Dimension });
const Inset = Schema.Int.check(Schema.isGreaterThanOrEqualTo(0));
const Coordinate = Schema.Finite;

export const DeviceSimulatorProfile = Schema.Struct({
  name: Model,
  label: Schema.String,
  landscape: Schema.Boolean,
  appearance: Appearance,
  reducedMotion: ReducedMotion,
  viewport: Dimensions,
  screen: Dimensions,
  deviceScaleFactor: Dimension,
  cutout: Schema.Literals(["home-button", "notch", "dynamic-island"]),
  safeArea: Schema.Struct({ top: Inset, right: Inset, bottom: Inset, left: Inset }),
});
export type DeviceSimulatorProfile = typeof DeviceSimulatorProfile.Type;

const Config = {
  device: Schema.optionalKey(Model),
  landscape: Schema.optionalKey(Schema.Boolean),
  appearance: Schema.optionalKey(Appearance),
  reducedMotion: Schema.optionalKey(ReducedMotion),
};
export const DeviceSimulatorAction = Schema.TaggedUnion({
  open: { url: Url, ...Config },
  navigate: { url: Url },
  configure: Config,
  tap: { x: Coordinate, y: Coordinate },
  type: { text: Schema.String.check(Schema.isMaxLength(4096)) },
  scroll: { dx: Coordinate, dy: Coordinate },
  press: { key: Schema.String.check(Schema.isMaxLength(64)) },
  back: {},
  forward: {},
  reload: {},
  close: {},
});
export type DeviceSimulatorAction = typeof DeviceSimulatorAction.Type;

export const DeviceSimulatorThread = Schema.Struct({ threadId: ThreadId });
export const DeviceSimulatorCommand = Schema.Struct({
  ...DeviceSimulatorThread.fields,
  action: DeviceSimulatorAction,
});

export const DeviceSimulatorFrame = Schema.Struct({
  models: Schema.Array(Model),
  url: Schema.NullOr(Schema.String),
  profile: Schema.NullOr(DeviceSimulatorProfile),
  jpeg: Schema.NullOr(Schema.String),
});
export type DeviceSimulatorFrame = typeof DeviceSimulatorFrame.Type;

export class DeviceSimulatorError extends Schema.TaggedError<DeviceSimulatorError>()(
  "DeviceSimulatorError",
  { message: Schema.String },
) {}
