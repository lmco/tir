import { H3Error } from "h3";
import { PROFILE_CONNECT_OUTCOMES, type ProfileConnectOutcome } from "~/utils/identityConnect";

export class ConnectPromptError extends H3Error {}

export class ConnectRefusedError extends H3Error {
  readonly outcome: ProfileConnectOutcome;

  constructor(outcome: ProfileConnectOutcome) {
    super(PROFILE_CONNECT_OUTCOMES[outcome]);
    this.outcome = outcome;
  }
}
