package com.bee.smartlife.service.impl;

import com.baomidou.mybatisplus.extension.conditions.query.QueryChainWrapper;
import com.baomidou.mybatisplus.extension.conditions.update.UpdateChainWrapper;
import com.baomidou.mybatisplus.extension.plugins.pagination.Page;
import com.bee.smartlife.dto.Result;
import com.bee.smartlife.dto.ScrollResult;
import com.bee.smartlife.dto.UserDTO;
import com.bee.smartlife.entity.Blog;
import com.bee.smartlife.entity.User;
import com.bee.smartlife.security.ShopPermission;
import com.bee.smartlife.service.IUserService;
import com.bee.smartlife.utils.UserHolder;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.Test;
import org.springframework.data.redis.connection.BitFieldSubCommands;
import org.springframework.data.redis.core.DefaultTypedTuple;
import org.springframework.data.redis.core.SetOperations;
import org.springframework.data.redis.core.StringRedisTemplate;
import org.springframework.data.redis.core.ValueOperations;
import org.springframework.data.redis.core.ZSetOperations;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.test.util.ReflectionTestUtils;

import java.sql.Timestamp;
import java.time.Instant;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.*;
import static org.mockito.Mockito.*;

class ConsistencyFixesTest {

    @AfterEach
    void tearDown() {
        UserHolder.removeUser();
    }

    @Test
    @SuppressWarnings("unchecked")
    void followCommonsBackfillsRedisFromDatabaseWhenCacheMissing() {
        UserDTO current = new UserDTO();
        current.setId(10L);
        UserHolder.saveUser(current);

        StringRedisTemplate redis = mock(StringRedisTemplate.class);
        SetOperations<String, String> setOps = mock(SetOperations.class);
        when(redis.opsForSet()).thenReturn(setOps);
        when(setOps.size("follows:10")).thenReturn(0L);
        when(setOps.size("follows:20")).thenReturn(0L);
        when(setOps.intersect("follows:10", "follows:20")).thenReturn(Set.of("200"));

        JdbcTemplate jdbc = mock(JdbcTemplate.class);
        when(jdbc.queryForList("SELECT follow_user_id FROM tb_follow WHERE user_id = ?", Long.class, 10L))
                .thenReturn(List.of(100L, 200L));
        when(jdbc.queryForList("SELECT follow_user_id FROM tb_follow WHERE user_id = ?", Long.class, 20L))
                .thenReturn(List.of(200L));

        IUserService userService = mock(IUserService.class);
        User commonUser = new User().setId(200L).setNickName("共同关注博主").setIcon("/imgs/a.jpg");
        when(userService.listByIds(List.of(200L))).thenReturn(List.of(commonUser));

        FollowServiceImpl service = new FollowServiceImpl();
        ReflectionTestUtils.setField(service, "stringRedisTemplate", redis);
        ReflectionTestUtils.setField(service, "userService", userService);
        ReflectionTestUtils.setField(service, "jdbc", jdbc);

        Result result = service.followCommons(20L);

        verify(setOps).add("follows:10", "100", "200");
        verify(setOps).add("follows:20", "200");
        assertThat(result.getSuccess()).isTrue();
        List<UserDTO> users = (List<UserDTO>) result.getData();
        assertThat(users).hasSize(1);
        assertThat(users.getFirst().getId()).isEqualTo(200L);
        assertThat(users.getFirst().getNickName()).isEqualTo("共同关注博主");
    }

    @Test
    @SuppressWarnings("unchecked")
    void signCountPreservesYesterdayStreakBeforeTodaysCheckIn() {
        UserDTO current = new UserDTO();
        current.setId(88L);
        UserHolder.saveUser(current);

        StringRedisTemplate redis = mock(StringRedisTemplate.class);
        ValueOperations<String, String> valueOps = mock(ValueOperations.class);
        when(redis.opsForValue()).thenReturn(valueOps);

        UserServiceImpl service = new UserServiceImpl();
        ReflectionTestUtils.setField(service, "stringRedisTemplate", redis);

        // 0b11110: yesterday and 3 prior days signed (4 days), today not yet signed
        when(valueOps.bitField(anyString(), any(BitFieldSubCommands.class))).thenReturn(List.of(0b11110L));
        assertThat(service.signCount().getData()).isEqualTo(4);

        // 0b11111: after signing today -> 5 days
        when(valueOps.bitField(anyString(), any(BitFieldSubCommands.class))).thenReturn(List.of(0b11111L));
        assertThat(service.signCount().getData()).isEqualTo(5);

        // 0b11100: missed both today and yesterday -> streak broken (0)
        when(valueOps.bitField(anyString(), any(BitFieldSubCommands.class))).thenReturn(List.of(0b11100L));
        assertThat(service.signCount().getData()).isEqualTo(0);
    }

    @Test
    @SuppressWarnings("unchecked")
    void queryBlogLikesUsesReverseRangeForLatestLikers() {
        StringRedisTemplate redis = mock(StringRedisTemplate.class);
        ZSetOperations<String, String> zSetOps = mock(ZSetOperations.class);
        when(redis.opsForZSet()).thenReturn(zSetOps);
        Set<String> latest = new LinkedHashSet<>(List.of("9", "8"));
        when(zSetOps.reverseRange("blog:liked:77", 0, 4)).thenReturn(latest);

        IUserService userService = mock(IUserService.class);
        QueryChainWrapper<User> queryChain = mock(QueryChainWrapper.class, RETURNS_SELF);
        doReturn(queryChain).when(queryChain).in(anyString(), anyCollection());
        doReturn(queryChain).when(queryChain).last(anyString());
        when(userService.query()).thenReturn(queryChain);
        when(queryChain.list()).thenReturn(List.of(
                new User().setId(9L).setNickName("最新点赞"),
                new User().setId(8L).setNickName("次新点赞")));

        BlogServiceImpl service = new BlogServiceImpl();
        ReflectionTestUtils.setField(service, "stringRedisTemplate", redis);
        ReflectionTestUtils.setField(service, "userService", userService);

        Result result = service.queryBlogLikes(77L);

        verify(zSetOps).reverseRange("blog:liked:77", 0, 4);
        assertThat(result.getSuccess()).isTrue();
        List<UserDTO> likers = (List<UserDTO>) result.getData();
        assertThat(likers).extracting(UserDTO::getId).containsExactly(9L, 8L);
    }

    @Test
    @SuppressWarnings("unchecked")
    void queryBlogOfFollowAccumulatesOffsetAndBackfillsWhenFeedEmpty() {
        UserDTO current = new UserDTO();
        current.setId(55L);
        UserHolder.saveUser(current);

        StringRedisTemplate redis = mock(StringRedisTemplate.class);
        ZSetOperations<String, String> zSetOps = mock(ZSetOperations.class);
        when(redis.opsForZSet()).thenReturn(zSetOps);
        when(zSetOps.zCard("feed:55")).thenReturn(0L);

        JdbcTemplate jdbc = mock(JdbcTemplate.class);
        Timestamp ts = Timestamp.from(Instant.ofEpochMilli(1000L));
        when(jdbc.queryForList(contains("INNER JOIN tb_follow"), eq(55L)))
                .thenReturn(List.of(Map.of("id", 301L, "create_time", ts)));

        Set<ZSetOperations.TypedTuple<String>> tuples = new LinkedHashSet<>();
        tuples.add(new DefaultTypedTuple<>("301", 1000.0));
        tuples.add(new DefaultTypedTuple<>("300", 1000.0));
        when(zSetOps.reverseRangeByScoreWithScores("feed:55", 0, 1000L, 0, 2)).thenReturn(tuples);
        when(zSetOps.reverseRangeByScoreWithScores("feed:55", 0, 1000L, 2, 2)).thenReturn(tuples);

        IUserService userService = mock(IUserService.class);
        when(userService.getById(anyLong())).thenReturn(new User().setId(20001L).setNickName("探店博主"));

        BlogServiceImpl service = spy(new BlogServiceImpl());
        ReflectionTestUtils.setField(service, "stringRedisTemplate", redis);
        ReflectionTestUtils.setField(service, "userService", userService);
        ReflectionTestUtils.setField(service, "jdbc", jdbc);

        QueryChainWrapper<Blog> queryChain = mock(QueryChainWrapper.class, RETURNS_SELF);
        doReturn(queryChain).when(queryChain).in(anyString(), anyCollection());
        doReturn(queryChain).when(queryChain).last(anyString());
        doReturn(queryChain).when(service).query();
        when(queryChain.list()).thenReturn(List.of(
                new Blog().setId(301L).setUserId(20001L),
                new Blog().setId(300L).setUserId(20001L)));

        // First page: backfills empty feed from DB
        Result page1 = service.queryBlogOfFollow(1000L, 0);
        verify(zSetOps).add("feed:55", "301", 1000L);
        ScrollResult sr1 = (ScrollResult) page1.getData();
        assertThat(sr1.getMinTime()).isEqualTo(1000L);
        assertThat(sr1.getOffset()).isEqualTo(2);

        // Second page at same timestamp max=1000, offset=2 -> next offset must accumulate to 4 (not reset to 2)
        Result page2 = service.queryBlogOfFollow(1000L, 2);
        ScrollResult sr2 = (ScrollResult) page2.getData();
        assertThat(sr2.getMinTime()).isEqualTo(1000L);
        assertThat(sr2.getOffset()).isEqualTo(4);
    }

    @Test
    void saveBlogRejectsNonExistentShop() {
        JdbcTemplate jdbc = mock(JdbcTemplate.class);
        when(jdbc.queryForObject("SELECT EXISTS(SELECT 1 FROM tb_shop WHERE id = ?)", Boolean.class, 999999L))
                .thenReturn(false);

        BlogServiceImpl service = new BlogServiceImpl();
        ReflectionTestUtils.setField(service, "jdbc", jdbc);

        Blog blog = new Blog().setTitle("测试标题").setContent("测试正文").setShopId(999999L);
        Result result = service.saveBlog(blog);

        assertThat(result.getSuccess()).isFalse();
        assertThat(result.getErrorMsg()).isEqualTo("关联商户不存在");
    }

    @Test
    void adjustShopSoldUpdatesCounterAndQueuesCacheSync() {
        JdbcTemplate jdbc = mock(JdbcTemplate.class);
        when(jdbc.update("UPDATE tb_shop SET sold=sold+? WHERE id=?", 1, 101L)).thenReturn(1);
        when(jdbc.update("UPDATE tb_shop SET sold=sold-? WHERE id=? AND sold>=?", 1, 101L, 1)).thenReturn(1);

        OrderLifecyclePersistence persistence = new OrderLifecyclePersistence(jdbc, mock(ShopPermission.class));

        persistence.adjustShopSold(101L, 1);
        verify(jdbc).update("UPDATE tb_shop SET sold=sold+? WHERE id=?", 1, 101L);
        verify(jdbc).update(contains("INSERT INTO tb_shop_cache_sync"), eq(101L));

        persistence.adjustShopSold(101L, -1);
        verify(jdbc).update("UPDATE tb_shop SET sold=sold-? WHERE id=? AND sold>=?", 1, 101L, 1);
        verify(jdbc, times(2)).update(contains("INSERT INTO tb_shop_cache_sync"), eq(101L));
    }

    @Test
    @SuppressWarnings("unchecked")
    void unlikeGuardsAgainstUnderflowAndAlwaysRemovesRedisMember() {
        UserDTO current = new UserDTO();
        current.setId(42L);
        UserHolder.saveUser(current);

        StringRedisTemplate redis = mock(StringRedisTemplate.class);
        ZSetOperations<String, String> zSetOps = mock(ZSetOperations.class);
        when(redis.opsForZSet()).thenReturn(zSetOps);
        when(zSetOps.score("blog:liked:99", "42")).thenReturn(123456.0);

        BlogServiceImpl service = spy(new BlogServiceImpl());
        ReflectionTestUtils.setField(service, "stringRedisTemplate", redis);

        UpdateChainWrapper<Blog> updateChain = mock(UpdateChainWrapper.class, RETURNS_SELF);
        doReturn(updateChain).when(updateChain).setSql(anyString());
        doReturn(updateChain).when(updateChain).eq(anyString(), any());
        doReturn(updateChain).when(updateChain).gt(anyString(), any());
        // Simulate liked already 0 in DB -> SQL affects 0 rows, Redis entry must still be cleaned
        when(updateChain.update()).thenReturn(false);
        doReturn(updateChain).when(service).update();

        Result res = service.likeBlog(99L);

        assertThat(res.getSuccess()).isTrue();
        verify(updateChain).gt("liked", 0);
        verify(zSetOps).remove("blog:liked:99", "42");
    }

    @Test
    @SuppressWarnings("unchecked")
    void queryBlogByUserIdEnrichesAuthorAndLikeStateSafely() {
        UserDTO current = new UserDTO();
        current.setId(10L);
        UserHolder.saveUser(current);

        StringRedisTemplate redis = mock(StringRedisTemplate.class);
        ZSetOperations<String, String> zSetOps = mock(ZSetOperations.class);
        when(redis.opsForZSet()).thenReturn(zSetOps);
        when(zSetOps.score("blog:liked:501", "10")).thenReturn(9999.0);

        IUserService userService = mock(IUserService.class);
        when(userService.getById(20L)).thenReturn(new User().setId(20L).setNickName("西湖探店君").setIcon("/imgs/u.jpg"));

        BlogServiceImpl service = spy(new BlogServiceImpl());
        ReflectionTestUtils.setField(service, "stringRedisTemplate", redis);
        ReflectionTestUtils.setField(service, "userService", userService);

        Blog b1 = new Blog().setId(501L).setUserId(20L).setTitle("好店推荐");
        Page<Blog> page = new Page<>();
        page.setRecords(List.of(b1));

        QueryChainWrapper<Blog> queryChain = mock(QueryChainWrapper.class, RETURNS_SELF);
        doReturn(queryChain).when(queryChain).eq(anyString(), any());
        doReturn(queryChain).when(queryChain).orderByDesc(anyString());
        when(queryChain.page(any())).thenReturn(page);
        doReturn(queryChain).when(service).query();

        Result result = service.queryBlogByUserId(1, 20L);
        assertThat(result.getSuccess()).isTrue();
        List<Blog> blogs = (List<Blog>) result.getData();
        assertThat(blogs).hasSize(1);
        assertThat(blogs.getFirst().getName()).isEqualTo("西湖探店君");
        assertThat(blogs.getFirst().getIcon()).isEqualTo("/imgs/u.jpg");
        assertThat(blogs.getFirst().getIsLike()).isTrue();
    }
}
