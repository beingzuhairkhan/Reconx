import { Module } from "@nestjs/common";
import { AuthController } from "./auth.controller";
import { AuthOperations } from "./auth.service";

@Module({ controllers: [AuthController], providers: [AuthOperations] })
export class AuthModule {}
