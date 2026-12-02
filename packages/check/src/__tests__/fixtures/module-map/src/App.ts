/** The app: everything in `src/` outside `src/modules/`. */
import { sized } from "./modules/b/Pub";
import { loose } from "@/modules/loose";
import { Component } from "@ramonda/core";
export const app = [sized, loose, Component];
