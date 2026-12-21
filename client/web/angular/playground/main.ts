/**
 * The Angular binding, driving the real SDK in a real browser.
 *
 * The unit tests mock `@fingerly/web-js`, which is right for testing the Angular
 * layer and proves nothing about the two fitting together. This does the
 * opposite: no mocks, the real collectors, and the binding used exactly as the
 * README documents it.
 *
 * One component rather than a card component with an input, because this
 * application is compiled just-in-time and JIT does not discover signal
 * inputs - they are found by the ahead-of-time compiler an app would normally
 * use.
 *
 * It uses `submit: false`, so no server answers: the score and level read
 * hidden, as they must with nobody to ask. The signal report is never kept in
 * the binding's state; `collect()` on the client is how to inspect one.
 */

// The compiler, first: this application is compiled in the page rather than
// ahead of time, and without this the first component fails asking for AOT.
import '@angular/compiler'

import { Component } from '@angular/core'
import { bootstrapApplication } from '@angular/platform-browser'

import { injectIdentify, provideFingerly, SuspectLevel } from '../src/index.js'

@Component({
  selector: 'fingerly-playground',
  standalone: true,
  template: `
    <h1>Fingerly — Angular binding</h1>

    <div class="bar">
      <button (click)="refresh()">refresh()</button>
      <span class="status">{{
        fingerly.isLoading() ? 'collecting…' : fingerly.isReady() ? 'ready' : 'idle'
      }}</span>
    </div>

    <div class="card">
      <h3>state</h3>
      <div class="row">
        <span class="k">visitor.id</span>
        <span class="v">{{ fingerly.visitor()?.id ?? 'none' }}</span>
      </div>
      <div class="row">
        <span class="k">risk.score</span>
        <span class="v">{{ fingerly.risk()?.score ?? 'hidden' }}</span>
      </div>
      <div class="row">
        <span class="k">risk.level</span>
        <span class="v" [class.hit]="fingerly.risk()?.level === high">{{ fingerly.risk()?.level ?? 'hidden' }}</span>
      </div>
      <div class="row">
        <span class="k">requestId</span>
        <span class="v">{{ fingerly.requestId() ?? '— (submit: false)' }}</span>
      </div>
      <div class="row">
        <span class="k">identified</span>
        <span class="v">{{ fingerly.identified() }}</span>
      </div>
      <div class="row">
        <span class="k">report</span>
        <span class="v">not kept in state (collect() to inspect)</span>
      </div>
      @if (fingerly.error(); as failure) {
        <div class="row">
          <span class="k">error</span><span class="v hit">{{ failure.message }}</span>
        </div>
      }
    </div>

    <div class="grid">
      <div class="card">
        <h3>result</h3>
        <div class="row"><span class="k">score</span><span class="v">{{ fingerly.risk()?.score ?? 'hidden' }}</span></div>
        <div class="row"><span class="k">level</span><span class="v">{{ fingerly.risk()?.level ?? 'hidden' }}</span></div>
        <div class="row"><span class="k">signals</span><span class="v">read on your backend</span></div>
      </div>
    </div>
  `,
})
export class Playground {
  readonly fingerly = injectIdentify({ immediate: true, tag: 'angular-playground' })
  readonly high = SuspectLevel.High

  refresh(): void {
    void this.fingerly.refresh().catch(() => undefined)
  }
}

void bootstrapApplication(Playground, {
  providers: [provideFingerly({ apiKey: 'pk_demo', consent: 'granted' })],
})
