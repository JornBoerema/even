import type { en } from "../en"
import { common } from "./common"
import { settings } from "./settings"
import { workspace } from "./workspace"
import { board } from "./board"
import { schedule } from "./schedule"

export const nl: typeof en = { common, workspace, settings, board, schedule }
