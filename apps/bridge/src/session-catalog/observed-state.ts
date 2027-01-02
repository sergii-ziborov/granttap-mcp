import {statSync} from 'node:fs';
import {join} from 'node:path';
import {homedir} from 'node:os';
import type {SessionInfo, SessionsStatus} from '../../../../packages/protocol/schema';
import {localTaskTransfers} from '../task-transfer';
import {nativeTranscriptSource} from '../sessions/native-source';
import {claudeLogPath} from '../sessions/scan/claude/shared';
import {previousNativeLines} from '../transcript-history/native-lines';
import {observeClaudeTurn,claudeTurnState,claudeWaits,withClaudeWaits,type ClaudeTurnClock} from '../sessions/scan/claude/turn-state';
import {observeCodexTurn,codexActiveTurnStartedAt,codexTurnState,type CodexTurnClock} from '../sessions/scan/codex/turn-state';
import {ts} from '../sessions/support/common';
import {grokResumeActivity} from '../providers/grok-activity';
import {antigravitySession} from "../providers/antigravity";
import {kimiSession} from "../providers/kimi";
import {cursorConversationSession} from '../sessions/cursor';
import {isDeliveryInFlight} from '../reply/in-flight';

type NativeClock={revision:string;lastActivityAt:number;claude:ClaudeTurnClock;codex:CodexTurnClock};
const clocks=new Map<string,NativeClock>();
export type SessionObservation={session:SessionInfo;revision:string};

/** Discovery may have started before an open chat finished its turn. Recheck before publication. */
export function refreshObservedCatalog(status: SessionsStatus): SessionsStatus {
  const refresh = (session: SessionInfo) => observeSessionExecution(session)?.session
    ?? ownedRun(session, localTaskTransfers().nativeSession(session).sessionId);
  return {...status, sessions: status.sessions.map(refresh), history: status.history?.map(refresh)};
}

/** A known chat uses one bounded native tail, never discovery across unrelated projects. */
export function observeSessionExecution(input:SessionInfo):SessionObservation|undefined {
  const native=localTaskTransfers().nativeSession(input);
  const observed=observeNativeTail(input,native);
  if(!observed)return;
  const session=ownedRun(observed.session,native.sessionId);
  // The revision moves when the run starts and ends, so an open chat republishes both times.
  return session===observed.session?observed:{session,revision:`${observed.revision}:owned-run`};
}

/**
 * A headless run this runtime started is still executing, however long its
 * current tool call keeps the transcript quiet. Only Idle is corrected:
 * Waiting and the provider's own Working stay as observed. A turn that ended and
 * left background work keeps the process alive too, but its agent has answered:
 * the chat stays Idle with `backgroundTasks`. Until 0.8.259 it read as Working,
 * for up to two hours after the answer.
 */
function ownedRun(session:SessionInfo,nativeId:string):SessionInfo {
  if(session.state!=='idle'||session.backgroundTasks)return session;
  return isDeliveryInFlight(session.sessionId)||isDeliveryInFlight(nativeId)?{...session,state:'working'}:session;
}

function withoutStop(session:SessionInfo):SessionInfo {
  const {stopped:_stopped,usageLimit:_limit,...rest}=session;
  return rest;
}

function observeNativeTail(input:SessionInfo,native:SessionInfo):SessionObservation|undefined {
  if(native.agent==='cursor'||native.agent==='antigravity'||native.agent==='kimi'){
    const current=native.agent==='cursor'?cursorConversationSession(native.sessionId)
      :native.agent==='kimi'?kimiSession(native.sessionId):antigravitySession(native.sessionId);
    return current?{session:{...input,state:current.state,lastActivityAt:current.lastActivityAt},revision:`${current.lastActivityAt}:${current.state}`}:undefined;
  }
  if(native.agent==='grok'){
    const live=grokResumeActivity(native);
    if(!native.cwd||!live)return;
    const root=process.env.GRANTTAP_GROK_SESSIONS_DIR??join(process.env.GROK_HOME??join(homedir(),'.grok'),'sessions');
    try{
      const stat=statSync(join(root,encodeURIComponent(native.cwd),native.sessionId,'updates.jsonl'));
      return {session:{...input,state:live.state,lastActivityAt:Math.max(input.lastActivityAt,live.updatedAt)},revision:`${stat.ino}:${stat.size}:${stat.mtimeMs}:${live.state}`};
    }catch{return;}
  }
  if(native.agent!=='claude'&&native.agent!=='codex')return;
  const path=nativeTranscriptSource(native)??(native.agent==='claude'?claudeLogPath(native.sessionId):undefined);
  if(!path)return;
  try{
    const stat=statSync(path),revision=`${stat.dev}:${stat.ino}:${stat.size}:${stat.mtimeMs}`;
    const key=`${native.agent}:${native.sessionId}:${path}`;
    let clock=clocks.get(key);
    if(clock?.revision!==revision){
      const window=previousNativeLines(path,native.sessionId);if(!window)return;
      clock={revision,lastActivityAt:0,claude:{},codex:{}};
      for(const line of window.lines){
        let row;try{row=JSON.parse(line.text)}catch{continue}
        if(row.isSidechain===true||row.sessionId&&row.sessionId!==native.sessionId)continue;
        clock.lastActivityAt=Math.max(clock.lastActivityAt,ts(row.timestamp));
        if(native.agent==='claude')observeClaudeTurn(row,clock.claude);else observeCodexTurn(row,clock.codex);
      }
      clocks.delete(key);clocks.set(key,clock);
      while(clocks.size>256)clocks.delete(clocks.keys().next().value!);
    }
    const at=Math.max(input.lastActivityAt,clock!.lastActivityAt);
    const state=native.agent==='claude'?claudeTurnState(clock!.claude,at,input.state)
      :clock!.codex.startedAt||clock!.codex.endedAt?codexTurnState(clock!.codex,at):input.state;
    // A Codex chat that went on after a stopped turn no longer shows that stop.
    if(native.agent!=='claude'){
      const session={...input,state,lastActivityAt:at,
        activeTurnStartedAt:codexActiveTurnStartedAt(clock.codex,input.activeTurnStartedAt)};
      return {session:state==='working'?withoutStop(session):session,revision:`${revision}:${state}`};
    }
    const waits=claudeWaits(clock!.claude,clock!.claude.turnEnded);
    return {session:withClaudeWaits({...input,state,lastActivityAt:at},waits),
      revision:`${revision}:${state}:${waits.backgroundTasks??0}:${(waits.backgroundWork??[]).map(work=>work.id).join(',')}:${waits.usageLimit?.resetsAt??0}`};
  }catch{return;}
}
