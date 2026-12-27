//! What the watch measures, behind [`Probes`] and [`Clock`] so tests use fakes.
//!
//! Every real probe is cheap and runs only while an incident is open: a TCP connect to
//! the gateway and to the home relay per sample (no raw-socket ICMP, no new crate), one
//! `sysinfo` network read per sample, and the gateway lookup, adapter list and backup
//! check once per incident through child processes and one process list.

use super::incident::{Adapter, Context, Sample};
use std::collections::HashSet;
use std::future::Future;
use std::net::{IpAddr, SocketAddr};
use std::pin::Pin;
use std::sync::{Mutex, RwLock};
use std::time::{Duration, Instant};

pub type BoxFut<'a, T> = Pin<Box<dyn Future<Output = T> + Send + 'a>>;

pub trait Probes: Send + Sync {
    /// Read once per incident (at most every 10 minutes).
    fn context(&self) -> BoxFut<'_, Context>;
    /// One sample; `gateway` comes from the last context.
    fn sample(&self, gateway: Option<IpAddr>) -> BoxFut<'_, Sample>;
}

/// Wall-clock milliseconds since the Unix epoch: records are matched to the phone's
/// journal lines, which carry wall-clock times, and a sleeping PC shows as a jump.
pub trait Clock: Send + Sync {
    fn now_ms(&self) -> u64;
}

pub struct SystemClock;

impl Clock for SystemClock {
    fn now_ms(&self) -> u64 {
        std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_millis() as u64).unwrap_or(0)
    }
}

/// The tunnel's bound endpoint, set by `iroh_tunnel::spawn`, read for the home relay.
static ENDPOINT: RwLock<Option<iroh::Endpoint>> = RwLock::new(None);

pub fn set_endpoint(ep: Option<iroh::Endpoint>) {
    if let Ok(mut slot) = ENDPOINT.write() {
        *slot = ep;
    }
}

/// The first home relay's URL and whether the endpoint is connected to it.
pub fn relay_now() -> Option<(String, bool)> {
    use iroh::Watcher as _;
    let ep = ENDPOINT.read().ok()?.clone()?;
    let status = ep.home_relay_status().get();
    let first = status.first()?;
    Some((first.url().to_string(), status.iter().any(|s| s.is_connected())))
}

const GW_TIMEOUT: Duration = Duration::from_millis(1_500);
const RELAY_TIMEOUT: Duration = Duration::from_secs(3);
/// A relay resolves to a handful of addresses (A and AAAA); more are not tried.
const RELAY_ADDRS_MAX: usize = 8;
const CHILD_TIMEOUT: Duration = Duration::from_secs(10);
/// Ports a home router usually accepts on (web UI, HTTPS UI, DNS over TCP). Only an
/// accepted connect counts: Windows retries a connect refused with a reset for about a
/// second, which would read as a slow LAN.
const GW_PORTS: [u16; 3] = [80, 443, 53];
/// Process names of backup and sync tools that fill an uplink (matched lowercase, as
/// a substring, so `rclone.exe` matches).
const BACKUP_NAMES: [&str; 8] = ["rclone", "restic", "kopia", "duplicati", "borg", "robocopy", "backup", "syncthing"];

#[derive(Default)]
pub struct RealProbes {
    /// Gateways that answered a ping but no TCP port: pinged from then on.
    ping_only: Mutex<HashSet<IpAddr>>,
    last_net: Mutex<Option<(Instant, u64, u64)>>,
}

impl Probes for RealProbes {
    fn context(&self) -> BoxFut<'_, Context> {
        Box::pin(async move {
            let gateway = default_gateway().await;
            let adapters = adapters().await;
            let backup = tokio::task::spawn_blocking(backup_processes).await.unwrap_or_default();
            Context { gateway, adapters, backup }
        })
    }

    fn sample(&self, gateway: Option<IpAddr>) -> BoxFut<'_, Sample> {
        Box::pin(async move {
            let relay = relay_now();
            let relay_url = relay.as_ref().map(|(u, _)| u.clone());
            let gw = async {
                match gateway {
                    Some(ip) => Some(self.gateway_rtt(ip).await),
                    None => None,
                }
            };
            let rl = async {
                match relay_url.as_deref().and_then(relay_host) {
                    Some(host) => relay_rtt(&host).await,
                    None => None,
                }
            };
            let (gw, relay_ms) = tokio::join!(gw, rl);
            let (rx_bps, tx_bps) = self.net_rates();
            Sample {
                gw_probed: gw.is_some(),
                gw_ms: gw.flatten(),
                relay: relay_url.as_deref().and_then(relay_host),
                relay_connected: relay.map(|(_, c)| c),
                relay_ms,
                rx_bps,
                tx_bps,
                ..Sample::default()
            }
        })
    }
}

impl RealProbes {
    async fn gateway_rtt(&self, ip: IpAddr) -> Option<u32> {
        let ping_only = self.ping_only.lock().map(|s| s.contains(&ip)).unwrap_or(false);
        if !ping_only {
            if let Some(ms) = tcp_rtt(GW_PORTS.iter().map(|p| SocketAddr::new(ip, *p)).collect(), GW_TIMEOUT).await {
                return Some(ms);
            }
        }
        let ms = ping_rtt(ip).await;
        if ms.is_some() && !ping_only {
            if let Ok(mut s) = self.ping_only.lock() {
                s.insert(ip);
            }
        }
        ms
    }

    /// Bytes per second in and out over every adapter but loopback, since the last call.
    fn net_rates(&self) -> (Option<u64>, Option<u64>) {
        let nets = sysinfo::Networks::new_with_refreshed_list();
        let (mut rx, mut tx) = (0u64, 0u64);
        for (name, data) in nets.list() {
            if name.to_lowercase().contains("loopback") || name == "lo" {
                continue;
            }
            rx = rx.saturating_add(data.total_received());
            tx = tx.saturating_add(data.total_transmitted());
        }
        let now = Instant::now();
        let Ok(mut last) = self.last_net.lock() else { return (None, None) };
        let prev = *last;
        let rates = prev.and_then(|(at, prx, ptx)| {
            let secs = now.duration_since(at).as_secs_f64();
            // A reading older than a slow sample's period is from an earlier incident:
            // its average would hide this one's peaks.
            (0.5..=60.0).contains(&secs).then(|| ((rx.saturating_sub(prx) as f64 / secs) as u64, (tx.saturating_sub(ptx) as f64 / secs) as u64))
        });
        *last = Some((now, rx, tx));
        match rates {
            Some((r, t)) => (Some(r), Some(t)),
            None => (None, None),
        }
    }
}

/// Connect time of the first address that accepts, or `None` when none does in time.
/// Every address is tried at once, so one that never answers costs no extra wait.
async fn tcp_rtt(addrs: Vec<SocketAddr>, limit: Duration) -> Option<u32> {
    let mut set = tokio::task::JoinSet::new();
    for addr in addrs {
        set.spawn(async move {
            let t = Instant::now();
            tokio::net::TcpStream::connect(addr).await.ok().map(|_| t.elapsed().as_millis() as u32)
        });
    }
    tokio::time::timeout(limit, async {
        while let Some(r) = set.join_next().await {
            if let Ok(Some(ms)) = r {
                return Some(ms);
            }
        }
        None
    })
    .await
    .ok()
    .flatten()
}

async fn relay_rtt(host: &str) -> Option<u32> {
    let addrs = tokio::time::timeout(RELAY_TIMEOUT, tokio::net::lookup_host((host, 443))).await.ok()?.ok()?;
    relay_connect(addrs).await
}

/// Every resolved address, not just the first: a relay's AAAA record often comes first,
/// and on a PC with no IPv6 route that one alone would read as a relay out of reach.
pub(super) async fn relay_connect(addrs: impl IntoIterator<Item = SocketAddr>) -> Option<u32> {
    tcp_rtt(addrs.into_iter().take(RELAY_ADDRS_MAX).collect(), RELAY_TIMEOUT).await
}

async fn run(program: &str, args: &[&str]) -> Option<String> {
    let mut cmd = tokio::process::Command::new(program);
    cmd.args(args).stdin(std::process::Stdio::null()).stderr(std::process::Stdio::null()).kill_on_drop(true);
    crate::util::process::hide_console_tokio(&mut cmd);
    let out = tokio::time::timeout(CHILD_TIMEOUT, cmd.output()).await.ok()?.ok()?;
    Some(String::from_utf8_lossy(&out.stdout).into_owned())
}

async fn ping_rtt(ip: IpAddr) -> Option<u32> {
    let ip = ip.to_string();
    let out = match std::env::consts::OS {
        "windows" => run("ping", &["-n", "1", "-w", "1000", &ip]).await,
        "macos" => run("ping", &["-c", "1", "-t", "1", &ip]).await,
        _ => run("ping", &["-c", "1", "-W", "1", &ip]).await,
    }?;
    parse_ping_ms(&out)
}

async fn default_gateway() -> Option<IpAddr> {
    match std::env::consts::OS {
        "windows" => parse_route_print(&run("route", &["print", "-4", "0.0.0.0"]).await?),
        "macos" => parse_macos_route(&run("route", &["-n", "get", "default"]).await?),
        _ => parse_ip_route(&run("ip", &["route", "show", "default"]).await?),
    }
}

async fn adapters() -> Vec<Adapter> {
    match std::env::consts::OS {
        "windows" => {
            let script = "Get-NetAdapter -Physical | ForEach-Object { $_.Name + '|' + $_.Status + '|' + $_.LinkSpeed }";
            run("powershell", &["-NoProfile", "-NonInteractive", "-Command", script])
                .await
                .map(|t| parse_windows_adapters(&t))
                .unwrap_or_default()
        }
        "linux" => tokio::task::spawn_blocking(linux_adapters).await.unwrap_or_default(),
        _ => Vec::new(),
    }
}

fn linux_adapters() -> Vec<Adapter> {
    let Ok(dir) = std::fs::read_dir("/sys/class/net") else { return Vec::new() };
    dir.filter_map(|e| e.ok())
        .filter(|e| e.file_name() != "lo")
        .map(|e| {
            let read = |f: &str| std::fs::read_to_string(e.path().join(f)).map(|s| s.trim().to_string()).ok();
            Adapter {
                name: e.file_name().to_string_lossy().into_owned(),
                up: read("operstate").as_deref() == Some("up"),
                mbps: read("speed").and_then(|s| s.parse::<i64>().ok()).filter(|s| *s > 0).map(|s| s as u64),
            }
        })
        .collect()
}

fn backup_processes() -> Vec<String> {
    use sysinfo::{ProcessesToUpdate, System};
    let mut sys = System::new();
    sys.refresh_processes(ProcessesToUpdate::All);
    let mut names: Vec<String> = sys
        .processes()
        .values()
        .map(|p| p.name().to_string_lossy().to_lowercase())
        .filter(|n| BACKUP_NAMES.iter().any(|b| n.contains(b)))
        .collect();
    names.sort();
    names.dedup();
    names
}

/// `https://euc1-1.relay.n0.iroh.link./` -> `euc1-1.relay.n0.iroh.link`.
pub fn relay_host(url: &str) -> Option<String> {
    let rest = url.split_once("://").map(|(_, r)| r).unwrap_or(url);
    let host = rest.split(['/', '?']).next()?;
    let host = host.rsplit_once(':').filter(|(_, p)| p.chars().all(|c| c.is_ascii_digit())).map(|(h, _)| h).unwrap_or(host);
    let host = host.trim_end_matches('.');
    (!host.is_empty()).then(|| host.to_string())
}

/// Windows `ping` (any language: `time=12ms`, `vrijeme<1ms`) and unix `time=12.3 ms`.
pub fn parse_ping_ms(out: &str) -> Option<u32> {
    for (i, c) in out.char_indices() {
        if c != '=' && c != '<' {
            continue;
        }
        let rest = &out[i + 1..];
        let num: String = rest.chars().take_while(|c| c.is_ascii_digit() || *c == '.').collect();
        if num.is_empty() {
            continue;
        }
        if rest[num.len()..].trim_start().starts_with("ms") {
            return num.parse::<f64>().ok().map(|v| v.round() as u32);
        }
    }
    None
}

/// The lowest-metric `0.0.0.0 0.0.0.0 <gateway> <interface> <metric>` row.
pub fn parse_route_print(out: &str) -> Option<IpAddr> {
    out.lines()
        .filter_map(|l| {
            let f: Vec<&str> = l.split_whitespace().collect();
            if f.len() >= 5 && f[0] == "0.0.0.0" && f[1] == "0.0.0.0" {
                let gw = f[2].parse::<IpAddr>().ok()?;
                let metric = f[4].parse::<u32>().unwrap_or(u32::MAX);
                Some((metric, gw))
            } else {
                None
            }
        })
        .min_by_key(|(m, _)| *m)
        .map(|(_, gw)| gw)
}

pub fn parse_macos_route(out: &str) -> Option<IpAddr> {
    out.lines().find_map(|l| l.trim().strip_prefix("gateway:").and_then(|g| g.trim().parse().ok()))
}

pub fn parse_ip_route(out: &str) -> Option<IpAddr> {
    out.lines().find_map(|l| {
        let mut f = l.split_whitespace();
        (f.next() == Some("default") && f.next() == Some("via")).then(|| f.next()?.parse().ok()).flatten()
    })
}

/// `Ethernet|Up|100 Mbps` rows from `Get-NetAdapter`.
pub fn parse_windows_adapters(out: &str) -> Vec<Adapter> {
    out.lines()
        .filter_map(|l| {
            let mut f = l.trim().splitn(3, '|');
            let name = f.next()?.trim();
            let status = f.next()?.trim();
            if name.is_empty() {
                return None;
            }
            Some(Adapter { name: name.to_string(), up: status.eq_ignore_ascii_case("up"), mbps: f.next().and_then(parse_link_speed) })
        })
        .collect()
}

/// `100 Mbps`, `2.5 Gbps`, `0 bps`.
pub fn parse_link_speed(s: &str) -> Option<u64> {
    let mut f = s.split_whitespace();
    let v: f64 = f.next()?.parse().ok()?;
    let mbps = match f.next()?.to_ascii_lowercase().as_str() {
        "gbps" => v * 1000.0,
        "mbps" => v,
        "kbps" => v / 1000.0,
        "bps" => v / 1_000_000.0,
        _ => return None,
    };
    (mbps >= 1.0).then_some(mbps.round() as u64)
}
