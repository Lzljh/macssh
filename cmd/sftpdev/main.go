package main

import (
	"crypto/ed25519"
	"crypto/rand"
	"crypto/subtle"
	"fmt"
	"log"
	"net"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"time"

	"github.com/pkg/sftp"
	"golang.org/x/crypto/ssh"
)

func main() {
	root, err := os.MkdirTemp("", "sftproot")
	if err != nil {
		log.Fatal(err)
	}
	_ = os.MkdirAll(filepath.Join(root, "sub", "deep"), 0o755)
	_ = os.MkdirAll(filepath.Join(root, "emptydir"), 0o755)
	_ = os.WriteFile(filepath.Join(root, "hello.txt"), []byte("hello macssh"), 0o644)
	_ = os.WriteFile(filepath.Join(root, "sub", "a.log"), []byte("log data here"), 0o644)
	_ = os.WriteFile(filepath.Join(root, "sub", "deep", "final.bin"), make([]byte, 2048), 0o644)

	if err := os.Chdir(root); err != nil {
		log.Fatal(err)
	}

	_, priv, _ := ed25519.GenerateKey(rand.Reader)
	signer, err := ssh.NewSignerFromKey(priv)
	if err != nil {
		log.Fatal(err)
	}

	config := &ssh.ServerConfig{
		PasswordCallback: func(c ssh.ConnMetadata, pass []byte) (*ssh.Permissions, error) {
			userOK := c.User() == "tester"
			passOK := subtle.ConstantTimeCompare(pass, []byte("test123")) == 1
			if userOK && passOK {
				return nil, nil
			}
			return nil, fmt.Errorf("auth denied")
		},
	}
	config.AddHostKey(signer)

	ln, err := net.Listen("tcp", "127.0.0.1:2299")
	if err != nil {
		log.Fatal(err)
	}
	log.Printf("dev sftp server listening on 127.0.0.1:2299 (tester/test123) root=%s", root)

	for {
		conn, err := ln.Accept()
		if err != nil {
			log.Fatal(err)
		}
		go handleConn(conn, config, root)
	}
}

func fakeLinuxStats() string {
	return `cpu  100 0 100 700 0 500 0 0 0 0
cpu  150 0 150 750 0 600 0 0 0 0
--MEM--
MemTotal:       16000000 kB
MemAvailable:    6000000 kB
--LOAD--
1.50 0.80 0.30 2/123 4567
--DF--
/dev/disk1s1  245107276 98042910 147064366   40%    /
`
}

func fakeOutput(cmd string) string {
	has := func(s string) bool { return strings.Contains(cmd, s) }
	switch {
	case has("apply"):
		return "deployment.apps/nginx created\nservice/nginx created\n"
	case has("'describe'"):
		return "Name:         nginx-abc\nNamespace:    default\nStatus:       Running\nNode:         node1/192.168.1.10\nEvents:       <none>\n"
	case has("'logs'"):
		return "10.244.0.1 - - [GET /] 200\n10.244.0.2 - - [GET /healthz] 200\n"
	case has("'delete'"):
		return "pod \"nginx-abc\" deleted\n"
	case has("'namespaces'") && has("'name'"):
		return "namespace/default\nnamespace/kube-system\nnamespace/kube-public\nnamespace/monitoring\n"
	case has("'nodes'") && has("json"):
		return nodeJSON()
	case has("'pods'") && has("json"):
		return podJSON()
	case has("'deployments'") && has("json"):
		return deployJSON()
	case has("'services'") && has("json"):
		return svcJSON()
	case has("'persistentvolumes'") && has("json"):
		return pvJSON()
	case has("'persistentvolumeclaims'") && has("json"):
		return pvcJSON()
	case has("'version'"):
		return "v1.29.4"
	default:
		if has("kubectl") {
			return ""
		}
	}
	return fakeLinuxStats()
}

const nsListJSON = `{"apiVersion":"v1","items":[` +
	`{"metadata":{"name":"default","creationTimestamp":"2026-01-15T08:00:00Z"},"status":{"phase":"Active"}},` +
	`{"metadata":{"name":"kube-system","creationTimestamp":"2026-01-15T08:00:00Z"},"status":{"phase":"Active"}},` +
	`{"metadata":{"name":"monitoring","creationTimestamp":"2026-02-01T08:00:00Z"},"status":{"phase":"Active"}}],` +
	`"kind":"List","metadata":{}}`

func nodeJSON() string {
	mk := func(name, ip, ver, ready, role string) string {
		readyStr := "False"
		if ready == "True" {
			readyStr = "True"
		}
		return `{"metadata":{"name":"` + name + `","labels":{"node-role.kubernetes.io/` + role + `":""},"creationTimestamp":"2026-01-15T08:00:00Z"},` +
			`"status":{"conditions":[{"type":"Ready","status":"` + readyStr + `"}],` +
			`"addresses":[{"type":"InternalIP","address":"` + ip + `"}],` +
			`"nodeInfo":{"kubeletVersion":"` + ver + `"},"allocatable":{"cpu":"4","memory":"8Gi"}}}`
	}
	return `{"apiVersion":"v1","kind":"List","items":[` +
		mk("master1", "192.168.1.10", "v1.29.4", "True", "control-plane") + `,` +
		mk("worker1", "192.168.1.11", "v1.29.4", "True", "worker") + `,` +
		mk("worker2", "192.168.1.12", "v1.28.9", "Unknown", "worker") + `]}`
}

func podJSON() string {
	mk := func(name, ns, node, ip, phase, img string, restarts int, ready bool) string {
		r := "false"
		if ready {
			r = "true"
		}
		return `{"metadata":{"name":"` + name + `","namespace":"` + ns + `","creationTimestamp":"2026-07-01T08:00:00Z"},` +
			`"spec":{"nodeName":"` + node + `","containers":[{"name":"main","image":"` + img + `"},{"name":"sidecar","image":"busybox"}]},` +
			`"status":{"phase":"` + phase + `","podIP":"` + ip + `",` +
			`"containerStatuses":[{"name":"main","ready":` + r + `,"restartCount":` + strconv.Itoa(restarts) + `,` +
			`"state":{"running":{"startedAt":"2026-07-01T08:05:00Z"}},"image":"` + img + `"},` +
			`{"name":"sidecar","ready":true,"restartCount":0,"state":{"running":{}},"image":"busybox"}]}}`
	}
	return `{"apiVersion":"v1","kind":"List","items":[` +
		mk("nginx-abc", "default", "worker1", "10.244.0.5", "Running", "nginx:1.25", 3, true) + `,` +
		mk("coredns-123", "kube-system", "master1", "10.244.0.2", "Running", "coredns:1.11", 0, true) + `,` +
		mk("pending-pod", "default", "", "", "Pending", "busybox", 0, false) + `]}`
}

func deployJSON() string {
	return `{"apiVersion":"v1","kind":"List","items":[` +
		`{"metadata":{"name":"nginx","namespace":"default","creationTimestamp":"2026-07-01T08:00:00Z"},` +
		`"spec":{"replicas":3},"status":{"readyReplicas":3,"updatedReplicas":3,"availableReplicas":3}},` +
		`{"metadata":{"name":"coredns","namespace":"kube-system","creationTimestamp":"2026-01-15T08:00:00Z"},` +
		`"spec":{"replicas":2},"status":{"readyReplicas":2,"updatedReplicas":2,"availableReplicas":2}}]}`
}

func svcJSON() string {
	return `{"apiVersion":"v1","kind":"List","items":[` +
		`{"metadata":{"name":"kubernetes","namespace":"default","creationTimestamp":"2026-01-15T08:00:00Z"},` +
		`"spec":{"type":"ClusterIP","clusterIP":"10.96.0.1","ports":[{"port":443,"protocol":"TCP"}]},` +
		`"status":{"loadBalancer":{}}},` +
		`{"metadata":{"name":"nginx-svc","namespace":"default","creationTimestamp":"2026-07-01T08:00:00Z"},` +
		`"spec":{"type":"NodePort","clusterIP":"10.96.0.100","ports":[{"port":80,"nodePort":30080,"protocol":"TCP"}]},` +
		`"status":{"loadBalancer":{}}}]}`
}

func pvJSON() string {
	return `{"apiVersion":"v1","kind":"List","items":[` +
		`{"metadata":{"name":"pv-data","creationTimestamp":"2026-01-15T08:00:00Z"},` +
		`"spec":{"capacity":{"storage":"50Gi"},"storageClassName":"local-path"},"status":{"phase":"Bound"}},` +
		`{"metadata":{"name":"pv-spare","creationTimestamp":"2026-01-15T08:00:00Z"},` +
		`"spec":{"capacity":{"storage":"20Gi"},"storageClassName":"local-path"},"status":{"phase":"Available"}}]}`
}

func pvcJSON() string {
	return `{"apiVersion":"v1","kind":"List","items":[` +
		`{"metadata":{"name":"data-nginx-0","namespace":"default","creationTimestamp":"2026-07-01T08:00:00Z"},` +
		`"spec":{"storageClassName":"local-path","volumeName":"pv-data"},"status":{"phase":"Bound"}}]}`
}

func handleConn(c net.Conn, config *ssh.ServerConfig, root string) {
	defer c.Close()
	sconn, chans, reqs, err := ssh.NewServerConn(c, config)
	if err != nil {
		return
	}
	defer sconn.Close()
	go ssh.DiscardRequests(reqs)

	for newChan := range chans {
		if newChan.ChannelType() != "session" {
			newChan.Reject(ssh.UnknownChannelType, "unsupported")
			continue
		}
		ch, requests, err := newChan.Accept()
		if err != nil {
			continue
		}
		go func(in <-chan *ssh.Request) {
			for req := range in {
				switch req.Type {
				case "subsystem":
					if len(req.Payload) > 4 && string(req.Payload[4:]) == "sftp" {
						req.Reply(true, nil)
						server, err := sftp.NewServer(ch)
						if err == nil {
							_ = server.Serve()
							_ = server.Close()
						}
						return
					}
					req.Reply(false, nil)
				case "exec":
					cmd := ""
					if len(req.Payload) > 4 {
						cmd = string(req.Payload[4:])
					}
					log.Printf("exec: %q", cmd)
					req.Reply(true, nil)
					out := fakeOutput(cmd)
					log.Printf("exec handled: %q -> %d bytes", cmd, len(out))
					if out == "\x00FAIL" {
						ch.SendRequest("exit-status", false, ssh.Marshal(struct{ Status uint32 }{1}))
						fmt.Fprint(ch.Stderr(), "kubectl: command error\n")
					} else {
						fmt.Fprint(ch, out)
						ch.SendRequest("exit-status", false, ssh.Marshal(struct{ Status uint32 }{0}))
					}
					_ = ch.CloseWrite()
					time.Sleep(50 * time.Millisecond)
					_ = ch.Close()
					return
				case "pty-req", "shell", "env":
					if req.WantReply {
						req.Reply(true, nil)
					}
				default:
					if req.WantReply {
						req.Reply(false, nil)
					}
				}
			}
		}(requests)
	}
}
