use std::net::{Ipv4Addr, UdpSocket};

/* THE ADDRESSES A DEVICE ON THIS COMPUTER'S NETWORK REACHES IT BY, for `ic sandbox code --lan`'s door.

Every IPv4 address of this computer's own interfaces, without loopback, link-local and the virtual bridges that containers
and virtual machines sit behind (no other device reaches those). The address the default route leaves from comes first:
it is the one a laptop on the same Wi-Fi most likely means. Unix asks the kernel (`getifaddrs`, so no program is run and
macOS answers the same way Linux does); Windows asks PowerShell for the adapters, whose names are what tell a Hyper-V or
WSL switch from the network card. Without a list, the route's own address stands alone, found the way a move's source finds
it (device_move/into.rs): a UDP socket that sends nothing. */

/// What an interface's name says about being a bridge for containers or virtual machines, lower-case. `veth` also covers
/// Hyper-V's `vEthernet`. Pure data.
const BRIDGES: &[&str] = &[
    "docker",
    "br-",
    "veth",
    "virbr",
    "cni",
    "podman",
    "lxc",
    "virtualbox",
    "vmware",
    "loopback",
];

/// Whether a device on the network can reach this computer at `ip` on the interface called `interface` (empty when the
/// name is not known). Pure.
pub fn reachable(interface: &str, ip: Ipv4Addr) -> bool {
    let name = interface.to_lowercase();
    !(ip.is_loopback()
        || ip.is_link_local()
        || ip.is_unspecified()
        || ip.is_broadcast()
        || ip.is_multicast()
        || BRIDGES.iter().any(|bridge| name.starts_with(bridge)))
}

/// The addresses of this computer's network interfaces, `route` first, each once. With nothing listed the route's own
/// address stands alone. Pure.
pub fn arranged(listed: &[(String, Ipv4Addr)], route: Option<Ipv4Addr>) -> Vec<Ipv4Addr> {
    let mut found: Vec<Ipv4Addr> = Vec::new();
    for (interface, ip) in listed {
        if reachable(interface, *ip) && !found.contains(ip) {
            found.push(*ip);
        }
    }
    if let Some(route) = route.filter(|route| reachable("", *route)) {
        match found.iter().position(|ip| *ip == route) {
            Some(at) => {
                found.remove(at);
                found.insert(0, route);
            }
            None if found.is_empty() => found.push(route),
            None => {}
        }
    }
    found
}

/// The address the default route leaves from: connecting a UDP socket sends nothing, it only picks the source address.
/// None without a route.
fn route_address() -> Option<Ipv4Addr> {
    let socket = UdpSocket::bind("0.0.0.0:0").ok()?;
    socket.connect("192.0.2.1:9").ok()?;
    match socket.local_addr().ok()?.ip() {
        std::net::IpAddr::V4(ip) => Some(ip),
        std::net::IpAddr::V6(_) => None,
    }
}

/// Every address a device on this computer's network reaches it by, the default route's first. Empty when it has none
/// (no network at all).
pub fn lan_ipv4s() -> Vec<Ipv4Addr> {
    arranged(&listed(), route_address())
}

#[cfg(unix)]
fn listed() -> Vec<(String, Ipv4Addr)> {
    let mut found = Vec::new();
    let mut head: *mut libc::ifaddrs = std::ptr::null_mut();
    // SAFETY: getifaddrs fills a list that stays valid until freeifaddrs; every entry is read, never kept, before it.
    unsafe {
        if libc::getifaddrs(&mut head) != 0 {
            return found;
        }
        let mut entry = head;
        while !entry.is_null() {
            let interface = &*entry;
            let flags = interface.ifa_flags as libc::c_int;
            let address = interface.ifa_addr;
            if !address.is_null()
                && (*address).sa_family as libc::c_int == libc::AF_INET
                && flags & libc::IFF_UP != 0
                && flags & libc::IFF_LOOPBACK == 0
            {
                let inet = &*(address as *const libc::sockaddr_in);
                let name = std::ffi::CStr::from_ptr(interface.ifa_name)
                    .to_string_lossy()
                    .into_owned();
                found.push((name, Ipv4Addr::from(u32::from_be(inet.sin_addr.s_addr))));
            }
            entry = interface.ifa_next;
        }
        libc::freeifaddrs(head);
    }
    found
}

/// One line per address, `<adapter name>|<address>`: a form that needs no table parsing and no language's headings.
#[cfg(windows)]
fn listed() -> Vec<(String, Ipv4Addr)> {
    const SCRIPT: &str = "Get-NetIPAddress -AddressFamily IPv4 | ForEach-Object { $_.InterfaceAlias + '|' + $_.IPAddress }";
    crate::docker::run_bounded(
        "powershell",
        &["-NoProfile", "-NonInteractive", "-Command", SCRIPT],
        std::time::Duration::from_secs(15),
    )
    .ok()
    .filter(|ran| ran.code == Some(0))
    .map(|ran| adapters(&ran.stdout))
    .unwrap_or_default()
}

/// The `<adapter name>|<address>` lines out of whatever else PowerShell printed. Pure.
#[cfg(any(windows, test))]
fn adapters(text: &str) -> Vec<(String, Ipv4Addr)> {
    text.lines()
        .filter_map(|line| {
            let (name, address) = line.trim().rsplit_once('|')?;
            Some((name.trim().to_string(), address.trim().parse().ok()?))
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn ip(text: &str) -> Ipv4Addr {
        text.parse().unwrap()
    }

    #[test]
    fn only_addresses_another_device_can_reach_are_kept() {
        assert!(reachable("enp1s0", ip("192.168.1.20")));
        assert!(reachable("tailscale0", ip("100.101.102.103")));
        assert!(reachable("Wi-Fi", ip("10.0.0.7")));
        assert!(!reachable("lo", ip("127.0.0.1")));
        assert!(!reachable("enp1s0", ip("169.254.10.2")));
        assert!(!reachable("docker0", ip("172.17.0.1")));
        assert!(!reachable("br-3f2a1c", ip("172.18.0.1")));
        assert!(!reachable("vEthernet (WSL)", ip("172.28.0.1")));
        assert!(!reachable(
            "VMware Network Adapter VMnet8",
            ip("192.168.50.1")
        ));
        assert!(!reachable("", ip("0.0.0.0")));
    }

    #[test]
    fn the_routes_address_comes_first_and_every_address_once() {
        let listed = vec![
            ("lo".to_string(), ip("127.0.0.1")),
            ("wlp2s0".to_string(), ip("10.0.0.7")),
            ("docker0".to_string(), ip("172.17.0.1")),
            ("enp1s0".to_string(), ip("192.168.1.20")),
            ("enp1s0".to_string(), ip("192.168.1.20")),
        ];
        assert_eq!(
            arranged(&listed, Some(ip("192.168.1.20"))),
            vec![ip("192.168.1.20"), ip("10.0.0.7")]
        );
        assert_eq!(
            arranged(&listed, None),
            vec![ip("10.0.0.7"), ip("192.168.1.20")]
        );
        // A route through an address no interface listing named is not added to a list that has others.
        assert_eq!(
            arranged(&listed, Some(ip("10.9.9.9"))),
            vec![ip("10.0.0.7"), ip("192.168.1.20")]
        );
    }

    #[test]
    fn with_no_list_the_route_stands_alone_and_with_neither_there_is_nothing() {
        assert_eq!(
            arranged(&[], Some(ip("192.168.1.20"))),
            vec![ip("192.168.1.20")]
        );
        assert!(arranged(&[], Some(ip("169.254.1.1"))).is_empty());
        assert!(arranged(&[], None).is_empty());
    }

    #[test]
    fn powershells_lines_are_read_whatever_else_it_printed() {
        let text = "WARNING: something\r\nEthernet|192.168.1.20\r\nvEthernet (WSL)|172.28.0.1\r\nEthernet|not an address\r\n\r\n";
        assert_eq!(
            adapters(text),
            vec![
                ("Ethernet".to_string(), ip("192.168.1.20")),
                ("vEthernet (WSL)".to_string(), ip("172.28.0.1")),
            ]
        );
    }

    #[test]
    fn this_computers_own_list_never_holds_loopback() {
        for address in lan_ipv4s() {
            assert!(reachable("", address), "{address}");
        }
    }
}
