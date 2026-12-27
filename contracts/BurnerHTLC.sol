// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

/**
 * BurnerHTLC: the EVM half of a GlobalBoost Burner swap.
 *
 * It holds a coin, an ERC-20 amount, an ERC-721 token or ERC-1155 tokens until
 * one of two things happens:
 *
 *   redeem   someone shows the 32-byte secret whose SHA-256 is the lock's hash,
 *            before the timelock. The asset goes to the lock's recipient.
 *   refund   the timelock has passed. The asset goes back to the lock's sender.
 *
 * Anyone may send either transaction. They decide nothing: the destination is
 * fixed when the lock is made. That lets a counterparty or a neighbour finish a
 * swap for someone who has no coins for fees on this chain.
 *
 * There is no owner, no fee, no upgrade and no way to pause it or to move an
 * asset anywhere except to the recipient or back to the sender.
 *
 * The id of a lock is a hash of its terms, so both sides of a swap can compute
 * it without reading events, and a lock with other terms is another lock.
 *
 * Not supported, on purpose: tokens that take a fee on transfer or change
 * balances by themselves (the lock would not hold what its terms say), and
 * ERC-1155 batch transfers.
 *
 * An NFT is locked with ONE transaction and no approval: the owner calls the
 * token's safeTransferFrom to this contract and passes
 * abi.encode(recipient, hash, timelock) as the data. A plain transferFrom of an
 * ERC-721 to this contract does not make a lock, and nothing can get that
 * token out again.
 */
contract BurnerHTLC {
    uint8 internal constant NATIVE = 0;
    uint8 internal constant ERC20 = 1;
    uint8 internal constant ERC721 = 2;
    uint8 internal constant ERC1155 = 3;

    uint8 internal constant OPEN = 1;
    uint8 internal constant REDEEMED = 2;
    uint8 internal constant REFUNDED = 3;

    struct Lock {
        address sender;
        address recipient;
        uint8 kind;
        address token;
        uint256 tokenId;
        uint256 amount;
        bytes32 hash;
        uint64 timelock;
        uint8 state;
        bytes32 secret;
    }

    /// Every lock ever made, by id. `state` is 0 for an id that was never used.
    mapping(bytes32 => Lock) public locks;

    uint256 private entered = 1;

    event Locked(bytes32 indexed id, address indexed sender, address indexed recipient, uint8 kind, address token, uint256 tokenId, uint256 amount, bytes32 hash, uint64 timelock);
    event Redeemed(bytes32 indexed id, bytes32 secret);
    event Refunded(bytes32 indexed id);

    modifier nonReentrant() {
        require(entered == 1, "reentered");
        entered = 2;
        _;
        entered = 1;
    }

    /// Locks the coins sent with the call.
    function lockNative(address recipient, bytes32 hash, uint64 timelock) external payable nonReentrant returns (bytes32) {
        return _open(Lock(msg.sender, recipient, NATIVE, address(0), 0, msg.value, hash, timelock, OPEN, 0));
    }

    /// Locks `amount` of an ERC-20 token. The caller approves this contract first.
    function lockERC20(address token, uint256 amount, address recipient, bytes32 hash, uint64 timelock) external nonReentrant returns (bytes32) {
        uint256 before = _balance(token);
        _call(token, abi.encodeWithSelector(0x23b872dd, msg.sender, address(this), amount)); // transferFrom
        require(_balance(token) - before == amount, "token changed the amount");
        return _open(Lock(msg.sender, recipient, ERC20, token, 0, amount, hash, timelock, OPEN, 0));
    }

    /// Called by an ERC-721 contract when a token is safe-transferred here. The data carries the terms.
    function onERC721Received(address, address from, uint256 tokenId, bytes calldata data) external nonReentrant returns (bytes4) {
        (address recipient, bytes32 hash, uint64 timelock) = abi.decode(data, (address, bytes32, uint64));
        _open(Lock(from, recipient, ERC721, msg.sender, tokenId, 1, hash, timelock, OPEN, 0));
        return 0x150b7a02;
    }

    /// Called by an ERC-1155 contract when tokens are safe-transferred here. The data carries the terms.
    function onERC1155Received(address, address from, uint256 id, uint256 value, bytes calldata data) external nonReentrant returns (bytes4) {
        (address recipient, bytes32 hash, uint64 timelock) = abi.decode(data, (address, bytes32, uint64));
        _open(Lock(from, recipient, ERC1155, msg.sender, id, value, hash, timelock, OPEN, 0));
        return 0xf23a6e61;
    }

    /// Pays the lock to its recipient. Open to anyone who knows the secret, until the timelock.
    function redeem(bytes32 id, bytes32 secret) external nonReentrant {
        Lock storage l = locks[id];
        require(l.state == OPEN, "not open");
        require(block.timestamp < l.timelock, "expired");
        require(sha256(abi.encodePacked(secret)) == l.hash, "wrong secret");
        l.state = REDEEMED;
        l.secret = secret;
        emit Redeemed(id, secret);
        _pay(l, l.recipient);
    }

    /// Returns the lock to its sender. Open to anyone, once the timelock has passed.
    function refund(bytes32 id) external nonReentrant {
        Lock storage l = locks[id];
        require(l.state == OPEN, "not open");
        require(block.timestamp >= l.timelock, "too early");
        l.state = REFUNDED;
        emit Refunded(id);
        _pay(l, l.sender);
    }

    /// ERC-165: this contract takes ERC-721 and ERC-1155 tokens.
    function supportsInterface(bytes4 interfaceId) external pure returns (bool) {
        return interfaceId == 0x01ffc9a7 || interfaceId == 0x150b7a02 || interfaceId == 0x4e2312e0;
    }

    function _open(Lock memory l) private returns (bytes32 id) {
        require(l.sender != address(0) && l.recipient != address(0) && l.recipient != address(this), "bad party");
        require(l.amount > 0, "nothing to lock");
        require(l.timelock > block.timestamp, "timelock passed");
        id = keccak256(abi.encode(block.chainid, address(this), l.sender, l.recipient, l.kind, l.token, l.tokenId, l.amount, l.hash, l.timelock));
        require(locks[id].state == 0, "lock exists");
        locks[id] = l;
        emit Locked(id, l.sender, l.recipient, l.kind, l.token, l.tokenId, l.amount, l.hash, l.timelock);
    }

    function _pay(Lock storage l, address to) private {
        if (l.kind == NATIVE) {
            (bool ok, ) = to.call{value: l.amount}("");
            require(ok, "payment failed");
        } else if (l.kind == ERC20) {
            _call(l.token, abi.encodeWithSelector(0xa9059cbb, to, l.amount)); // transfer
        } else if (l.kind == ERC721) {
            _call(l.token, abi.encodeWithSelector(0x23b872dd, address(this), to, l.tokenId)); // transferFrom
        } else {
            _call(l.token, abi.encodeWithSelector(0xf242432a, address(this), to, l.tokenId, l.amount, "")); // safeTransferFrom
        }
    }

    function _balance(address token) private view returns (uint256) {
        (bool ok, bytes memory ret) = token.staticcall(abi.encodeWithSelector(0x70a08231, address(this))); // balanceOf
        require(ok && ret.length == 32, "not a token");
        return abi.decode(ret, (uint256));
    }

    /// Calls a token and accepts both kinds found in the wild: those that return true and those that return nothing.
    function _call(address token, bytes memory data) private {
        require(token.code.length > 0, "not a contract");
        (bool ok, bytes memory ret) = token.call(data);
        require(ok && (ret.length == 0 || (ret.length == 32 && abi.decode(ret, (bool)))), "token call failed");
    }
}
