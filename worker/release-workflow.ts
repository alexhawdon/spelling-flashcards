import { WorkflowEntrypoint, type WorkflowEvent, type WorkflowStep } from 'cloudflare:workers';
import type { SharedPractice } from './shared-practice';

export type ReleaseCommand =
  | { operation: 'checkpoint'; versionId: string }
  | { operation: 'rewind'; objectId: string; bookmark: string };

export class PracticeRelease extends WorkflowEntrypoint<unknown, ReleaseCommand> {
  private practice() {
    const namespace = this.ctx.exports
      .SharedPractice as unknown as DurableObjectNamespace<SharedPractice>;
    return namespace.getByName('practice');
  }

  async run(event: WorkflowEvent<ReleaseCommand>, step: WorkflowStep) {
    const request = event.payload;
    if (request.operation === 'checkpoint') {
      return step.do(
        'Bookmark the active release',
        { retries: { limit: 24, delay: '15 seconds' } },
        async () => JSON.stringify(await this.practice().releaseCheckpoint(request.versionId))
      );
    }
    if (request.operation !== 'rewind') throw new Error('Unknown release operation.');

    // Scheduling changes the next storage session. Let the operator check the
    // existing instance before retrying an ambiguous result.
    const returnBookmark = await step.do(
      'Schedule the rewind',
      { retries: { limit: 0, delay: '1 second' } },
      () => this.practice().scheduleReleaseRewind(request.objectId, request.bookmark)
    );
    await step.do(
      'Apply and confirm the rewind',
      { retries: { limit: 12, delay: '5 seconds' } },
      async () => {
        // A deliberate abort breaks this RPC. Check the new instance even
        // when the restart call fails.
        await this.practice()
          .restartForReleaseRewind(returnBookmark)
          .catch(() => {});
        await this.practice().confirmReleaseRewind(returnBookmark);
      }
    );
    return JSON.stringify({
      objectId: request.objectId,
      bookmark: request.bookmark,
      returnBookmark,
    });
  }
}
