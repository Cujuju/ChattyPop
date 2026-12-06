export declare const DEV_APP_NAME: string;
export interface DevLaunchCommand {
  path: string;
  script: string;
  args: string[];
}
export declare function devLaunchCommand(root: string, systemRoot: string, appArgs?: readonly string[]): DevLaunchCommand;
export declare function joinArgs(args: readonly string[]): string;
