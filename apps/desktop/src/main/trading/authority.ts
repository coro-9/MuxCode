/** Qualification interlock. Trading automation opens only when the
 * role-isolation stack is wired into this process: a TradingRunnerToolsPort
 * (gateway + provider surface compiler) attached to the runner AND a bound
 * TradingToolGateway on the service. A prompt is not an authority boundary;
 * neither is a config key a provider silently ignores. When the stack is
 * absent the interlock stays closed; the renderer cannot lift it.
 */
export function assertTradingAutomationReady(isolated: boolean): void {
  if (!isolated) throw Error('TRADING_PROVIDER_TOOL_ISOLATION_UNAVAILABLE');
}
